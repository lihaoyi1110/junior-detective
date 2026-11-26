/* ==========================================================
   Cloudflare Pages Function · /api/model-config
   
   GET  — 返回部署端环境变量里的默认 base / model / configured（Key 不回传）
   POST — 在 Pages 上不落库（家长配置统一存浏览器 localStorage）；
          可以附带 base/model/key 跑一次连通性测试，返回 ok:true 表示可用
   
   这个路由只是给家长一个「当前线上默认配置是什么」的参考，
   真正生效的配置合并逻辑在 /api/judge 和前端 model.js 里：
     请求里带 config → 用家长的
     否则 Pages 环境变量 → 用部署端默认的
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

export async function onRequestGet(context) {
  const env = context.env || {};
  return json({
    base: env.LLM_BASE_URL || 'https://api.deepseek.com/v1',
    model: env.LLM_MODEL || 'deepseek-chat',
    configured: !!env.LLM_API_KEY,
    source: 'server'
  });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  let payload = {};
  try { payload = await context.request.json(); } catch(e) {}
  const base = String((payload && payload.base) || '').trim();
  const model = String((payload && payload.model) || '').trim();
  const key = String((payload && payload.key) || '').trim();
  if (base && !/^https?:\/\//.test(base)) return json({ ok:false, error:'接口地址需以 http(s):// 开头' }, 400);
  if (base && key) {
    /* 家长填了 base+key 时跑一次 ping，让前端「测试连接」按钮能收到结果 */
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 12000);
    try {
      const t0 = Date.now();
      const r = await fetch(base.replace(/\/+$/, '') + '/chat/completions', {
        method:'POST',
        headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
        body: JSON.stringify({ model: model || env.LLM_MODEL || 'deepseek-chat',
                               temperature: 0.2, max_tokens: 16,
                               messages: [{role:'system',content:'简洁助手，只回一个词。'},
                                          {role:'user',content:'回复"在线"两个字。'}] }),
        signal: ctrl.signal
      });
      clearTimeout(t);
      if (!r.ok) return json({ ok:false, error:'HTTP '+r.status });
      const d = await r.json();
      return json({ ok:true, ms: Date.now()-t0, base: base.replace(/\/+$/, '') });
    } catch(e) {
      clearTimeout(t);
      return json({ ok:false, error: String(e.message||e) });
    }
  }
  return json({ ok:true, message:'家长配置保存到浏览器 localStorage（不走服务器）' });
}
