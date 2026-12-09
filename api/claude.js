export const config = { runtime: 'edge' };

const WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 20;
const MAX_BODY_BYTES = 256 * 1024;
// Żądania z dokumentem (PDF) albo obrazem — np. odczyt faktury kosztowej — mogą być większe.
const MAX_DOC_BODY_BYTES = 3 * 1024 * 1024;

function hasFileBlock(payload) {
  return Array.isArray(payload?.messages) && payload.messages.some((m) =>
    Array.isArray(m?.content) && m.content.some((b) => b && (b.type === 'document' || b.type === 'image')));
}
const buckets = new Map();

function json(data, status, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}

function corsHeaders(req) {
  const origin = req.headers.get('origin');
  const allowed = process.env.APP_ORIGIN || 'https://www.mydecolab.pl';
  return origin === allowed ? {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Vary': 'Origin',
  } : {};
}

function clientKey(req) {
  return req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

function isRateLimited(key) {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    buckets.set(key, { startedAt: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > MAX_REQUESTS_PER_WINDOW;
}

async function requireUser(req) {
  const authorization = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return null;
  const token = authorization.replace(/^Bearer\s+/i, '');
  const supabaseUrl = process.env.SUPABASE_URL || 'https://rkcidwusjzvfwxszotnb.supabase.co';
  const supabaseKey = process.env.SUPABASE_ANON_KEY;
  if (!supabaseKey) throw new Error('SUPABASE_ANON_KEY is not configured');
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` },
  });
  return response.ok ? response.json() : null;
}

async function consumeQuota(user) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.SUPABASE_URL || 'https://rkcidwusjzvfwxszotnb.supabase.co';
  if (!serviceKey) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  const tenantId = user.app_metadata?.tenant_id || null;
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_ai_quota`, {
    method: 'POST',
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_user_id: user.id, p_tenant_id: tenantId, p_max_requests: 60, p_max_tokens: 180000 }),
  });
  if (!response.ok) throw new Error('AI quota check failed');
  return response.json();
}

export default async function handler(req) {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors });
  }

  if (req.method !== 'POST') {
    return json({ error: { message: 'Method not allowed' } }, 405, cors);
  }
  if (Object.keys(cors).length === 0 && req.headers.get('origin')) {
    return json({ error: { message: 'Origin not allowed' } }, 403);
  }
  if (isRateLimited(clientKey(req))) {
    return json({ error: { message: 'Zbyt wiele żądań. Spróbuj ponownie za chwilę.' } }, 429, {
      ...cors, 'Retry-After': '60',
    });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return json({ error: { message: 'Usługa AI nie jest skonfigurowana.' } }, 500, cors);
  }

  try {
    const user = await requireUser(req);
    if (!user) return json({ error: { message: 'Wymagane jest zalogowanie.' } }, 401, cors);
    const quota = await consumeQuota(user);
    if (!quota.allowed) return json({ error: { message: 'Limit użycia AI został osiągnięty. Spróbuj ponownie później.' } }, 429, { ...cors, 'Retry-After': '3600' });

    const body = await req.text();
    const bodyBytes = new TextEncoder().encode(body).length;
    if (bodyBytes > MAX_DOC_BODY_BYTES) {
      return json({ error: { message: 'Żądanie jest zbyt duże.' } }, 413, cors);
    }
    let payload;
    try { payload = JSON.parse(body); } catch {
      return json({ error: { message: 'Nieprawidłowy JSON.' } }, 400, cors);
    }
    if (bodyBytes > MAX_BODY_BYTES && !hasFileBlock(payload)) {
      return json({ error: { message: 'Żądanie jest zbyt duże.' } }, 413, cors);
    }
    if (!payload || !Array.isArray(payload.messages) || payload.messages.length < 1 ||
        payload.messages.length > 40 || typeof payload.system !== 'string' ||
        payload.system.length > 50000) {
      return json({ error: { message: 'Nieprawidłowy format żądania.' } }, 400, cors);
    }
    const messages = payload.messages.every((message) =>
      message && (message.role === 'user' || message.role === 'assistant') &&
      (typeof message.content === 'string' ||
        (Array.isArray(message.content) && message.content.length <= 10))
    );
    if (!messages) return json({ error: { message: 'Nieprawidłowa historia rozmowy.' } }, 400, cors);
    const safePayload = {
      model: 'claude-sonnet-5',
      max_tokens: Math.min(Math.max(Number(payload.max_tokens) || 3000, 1), 4000),
      system: payload.system,
      messages: payload.messages,
    };

    // Edge Functions musza zaczac odpowiadac w 25 s, a odpowiedz Claude potrafi trwac
    // dluzej (dlugi mail + 3000 tokenow) -> 504. Dlatego pytamy Claude w trybie stream,
    // a klientowi od razu zaczynamy wysylac biale znaki (JSON.parse je ignoruje)
    // i na koncu doklejamy gotowy JSON w tym samym formacie co zwykla odpowiedz.
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({ ...safePayload, stream: true }),
    });

    if (!response.ok || !response.body) {
      const data = await response.text();
      return new Response(data, {
        status: response.status,
        headers: { 'Content-Type': 'application/json', ...cors },
      });
    }

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const upstream = response.body.getReader();
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode(' '));
        let buffer = '';
        let text = '';
        let stopReason = null;
        let usage = {};
        let errorMessage = null;
        const handleEvent = (block) => {
          const dataLine = block.split('\n').find((l) => l.startsWith('data:'));
          if (!dataLine) return;
          let ev;
          try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { return; }
          if (ev.type === 'message_start' && ev.message?.usage) {
            usage = { ...usage, ...ev.message.usage };
          } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
            text += ev.delta.text || '';
          } else if (ev.type === 'message_delta') {
            if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
            if (ev.usage) usage = { ...usage, ...ev.usage };
          } else if (ev.type === 'error') {
            errorMessage = ev.error?.message || 'Błąd usługi AI.';
          }
        };
        try {
          for (;;) {
            const { done, value } = await upstream.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop();
            blocks.forEach(handleEvent);
            controller.enqueue(encoder.encode(' '));
          }
          if (buffer.trim()) handleEvent(buffer);
        } catch (err) {
          console.error('Claude stream error', err);
          errorMessage = errorMessage || 'Przerwano połączenie z usługą AI.';
        }
        const result = errorMessage
          ? { error: { message: errorMessage } }
          : { type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: stopReason, usage };
        controller.enqueue(encoder.encode(JSON.stringify(result)));
        controller.close();
      },
      cancel() { upstream.cancel().catch(() => {}); },
    });

    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
    });
  } catch (err) {
    console.error('Claude proxy error', err);
    return json({ error: { message: 'Wewnętrzny błąd usługi AI.' } }, 500, cors);
  }
}
