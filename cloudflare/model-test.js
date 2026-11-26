/* ==========================================================
   Cloudflare Pages Function · /api/model-test
   
   家长「测试连接」按钮点击时调用。
   接受家长传的 base / model / key，或回退到 Pages 环境变量。
   返回 { ok, model, ms, reply } 或 { ok:false, error }。
   
   不存家长 Key，只在本次请求里用一下就丢。
   ========================================================== */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400'
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, CORS)
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequest(context) {
  const env = context.env || {};
  let payload = {};
  try { payload = await context.request.json(); } catch(e) { return json({ ok:false, error:'请求体不是 JSON' }, 400); }
  if (!payload) payload = {};

  const base = String((payload.base && payload.base.trim()) || env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
  const model = (payload.model && payload.model.trim()) || env.LLM_MODEL || 'deepseek-chat';
  const key = (payload.key && payload.key.trim()) || env.LLM_API_KEY || '';
  if (!key) return json({ ok:false, error:'还没有可用的 API Key' });

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  const t0 = Date.now();
  try {
    const r = await fetch(base + '/chat/completions', {
      method:'POST',
      headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
      body: JSON.stringify({ model, temperature:0.2, max_tokens:16,
                             messages:[{role:'system',content:'简洁助手，只回一个词。'},
                                       {role:'user',content:'回复"在线"两个字。'}] }),
      signal: ctrl.signal
    });
    clearTimeout(t);
    if (!r.ok) return json({ ok:false, error:'HTTP '+r.status });
    const d = await r.json();
    const reply = String((((d.choices||[])[0]||{}).message||{}).content||'').trim().slice(0,20);
    return json({ ok:true, model, base, ms:Date.now()-t0, reply });
  } catch(e) {
    clearTimeout(t);
    return json({ ok:false, error: String(e.message||e) });
  }
}
