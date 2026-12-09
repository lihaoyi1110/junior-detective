/* ==========================================================
   Cloudflare Pages Function · POST /api/ocr
   把作业本照片转成题目原文（只转录，不解答）。

   配置优先级：
     1) Pages 环境变量 VISION_API_KEY / VISION_BASE_URL / VISION_MODEL
     2) 复用语音识别的 SiliconFlow Key（STT_API_KEY）——同一把 Key
        在 SiliconFlow 上可以直接调用视觉模型，通常无需另外申请

   请求：{ image: "data:image/jpeg;base64,..." }
   返回：{ text: "题目原文", model }
   ========================================================== */

const DEFAULT_BASE = 'https://api.siliconflow.cn/v1';
const DEFAULT_MODEL = 'Qwen/Qwen2.5-VL-7B-Instruct';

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

function resolve(env) {
  const e = env || {};
  return {
    base: String(e.VISION_BASE_URL || e.STT_BASE_URL || DEFAULT_BASE).replace(/\/+$/, ''),
    model: e.VISION_MODEL || DEFAULT_MODEL,
    explicitModel: !!e.VISION_MODEL,
    /* 优先专用识图 Key，没有就复用语音的 Key */
    key: e.VISION_API_KEY || e.STT_API_KEY || ''
  };
}

const PROMPT = `这是一张小学作业或试卷的照片。请把照片里最上面的一道题原样抄写出来。

要求：
1. 只输出题目原文，不要解答，不要解释，不要加"题目："之类的前缀。
2. 数字、单位、分数、括号、标点都要保留，不要改写措辞。
3. 如果图里有多道题，只抄最上面一道。
4. 如果有 OCR 认不清的字，按最可能的读法写出来，不要留空格或问号。
5. 不要输出任何 markdown 标记。`;

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequestGet(context) {
  const cfg = resolve(context.env);
  return json({ ok: !!cfg.key, model: cfg.model, base: cfg.base });
}

export async function onRequestPost(context) {
  const cfg = resolve(context.env);
  if (!cfg.key) {
    return json({
      error: '识图服务还没配置。请在 Pages 环境变量里加 VISION_API_KEY，或复用 STT_API_KEY（SiliconFlow 的同一把 Key 可直接调视觉模型）。'
    }, 503);
  }

  let payload;
  try { payload = await context.request.json(); } catch (e) { return json({ error: '请求体不是 JSON' }, 400); }
  const image = payload && payload.image;
  if (!image || typeof image !== 'string' || image.indexOf('data:image/') !== 0) {
    return json({ error: '缺少图片数据' }, 400);
  }
  /* 图片本体限制 6MB，避免一次请求过大 */
  if (image.length > 8 * 1024 * 1024) return json({ error: '图片太大了，请重拍或换个角度' }, 413);

  const body = {
    model: cfg.model,
    temperature: 0.1,
    max_tokens: 800,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: PROMPT },
        { type: 'image_url', image_url: { url: image } }
      ]
    }]
  };

  const models = cfg.explicitModel
    ? [cfg.model]
    : [cfg.model, 'Qwen/Qwen2-VL-7B-Instruct'];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000);
  let lastErr = null;
  try {
    for (const model of models) {
      body.model = model;
      const r = await fetch(cfg.base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const raw = await r.text();
      if (!r.ok) {
        lastErr = { error: '识图服务 HTTP ' + r.status, detail: raw.slice(0, 200) };
        /* 限流：给一句人话，别让家长以为坏了 */
        if (r.status === 429) {
          return json({ error: '识图有点拥挤，等几秒再试一次' }, 429);
        }
        /* 模型名不存在时换下一个候选，其他错误直接返回 */
        if ((r.status === 400 || r.status === 404) && /model/i.test(raw)) continue;
        return json(lastErr, 502);
      }
      const data = JSON.parse(raw);
      const text = String((((data.choices || [])[0] || {}).message || {}).content || '')
        .replace(/```[\s\S]*?```/g, m => m.replace(/```/g, ''))
        .trim();
      if (!text) return json({ error: '没认出文字，换一张更清楚的照片试试' }, 502);
      return json({ text: text.slice(0, 1200), model });
    }
    return json(lastErr || { error: '识图模型不可用' }, 502);
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '识图超时，请重试' : String((e && e.message) || e);
    return json({ error: msg }, 502);
  } finally {
    clearTimeout(timer);
  }
}
