/* ==========================================================
   Cloudflare Pages Function · POST /api/compose
   把一段题目原文拆成「一步一步的问答」，供答题页直接使用。

   配置优先级与 /api/judge 一致：
     1) 请求体里的 config（家长自己填的 Key）
     2) Pages 环境变量 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL

   请求：{ stem: "题目原文", grade?: "四年级" }
   返回：{ title, type, grade, level, minutes, steps:[...] }
   ========================================================== */

const TYPES = ['逻辑推理', '周期', '倒推', '容斥', '排列组合', '统筹', '找次品', '行程',
  '鸡兔同笼', '归一', '植树', '工程', '盈亏', '年龄', '综合'];
const GRADES = ['三年级', '四年级', '五年级', '六年级'];
const DIMS = ['reading', 'relation', 'model', 'calc', 'transfer'];

const SYSTEM = `你是「少年侦探社」的命题助手。给定一道小学数学题，你要把它拆成 4 到 5 个递进的小问题，
让孩子一步步自己推出来，而不是直接给答案。

规则：
1. 第 1 步一定是审题：这道题在问什么 / 哪个词最关键。
2. 中间步骤拆数量关系与建模：先求什么、为什么。
3. 最后 1 步落到计算或结论。
4. 每一步只问一件事，问题要口语化、短，像老师在旁边轻声问。
5. 每一步给出「希望孩子说到的概念」和「可以接受的同义说法」3-6 个。
6. 每一步给出 0-2 个「常见混淆」，每个混淆带 3-5 个典型错误说法。
7. 绝对不要在 q 里写出答案，也不要在 keys 里直接写最终答案数字。
8. 题型必须按题目实际内容判断，不要臆造题目里没有的情节：
   - 出现路程、速度、时间、相遇、追及 → 行程
   - 出现鸡和兔、头和脚 → 鸡兔同笼
   - 出现工程队、修路、水池进出水 → 工程
   - 出现归一、单价、总量 → 归一
   - 出现盈亏、多多少少、分配 → 盈亏
   - 出现年龄差、几年后 → 年龄
   - 出现棵树、间隔、全长 → 植树
   - 出现循环、每隔几天、星期 → 周期
   - 从结果倒推起点 → 倒推
   - 出现重叠、至少、都参加 → 容斥
   - 出现排顺序、选几个 → 排列组合
   - 出现怎样安排最省时、最少次数 → 统筹
   - 出现天平、找出次品 → 找次品
   - 推理、真假话、逻辑条件 → 逻辑推理
   - 都不符合才用「综合」
9. 标题要概括这道题本身，不要写「修路问题」这种和题目无关的名字。

严格输出 JSON，不要代码块，不要多余文字：
{
  "title": "不超过 12 个字的短标题",
  "type": "行程|鸡兔同笼|归一|工程|盈亏|年龄|植树|周期|倒推|容斥|排列组合|统筹|找次品|逻辑推理|综合",
  "grade": "三年级|四年级|五年级|六年级",
  "level": 1,
  "minutes": 6,
  "steps": [
    {
      "q": "第一个小问题",
      "dim": "reading|relation|model|calc|transfer",
      "probe": "这一步在训练什么（4-8 字）",
      "expect": { "label": "希望说到的概念", "keys": ["同义说法1", "同义说法2"] },
      "confuse": [ { "label": "常见混淆", "keys": ["典型错误说法"] } ],
      "tag": "审题|关系|建模|计算|迁移"
    }
  ]
}`;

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

function resolveConfig(reqConfig, env) {
  const r = reqConfig || {};
  const e = env || {};
  return {
    base: String((r.base && r.base.trim()) || e.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, ''),
    model: (r.model && r.model.trim()) || e.LLM_MODEL || 'deepseek-chat',
    key: (r.key && r.key.trim()) || e.LLM_API_KEY || ''
  };
}

function pick(list, v, fallback) {
  return list.indexOf(v) >= 0 ? v : fallback;
}

/* 校验并补齐模型返回的结构，避免半成品进答题页 */
function normalize(out, fallbackGrade) {
  const steps = (Array.isArray(out.steps) ? out.steps : []).map(s => {
    if (!s || typeof s.q !== 'string' || !s.q.trim()) return null;
    const exp = s.expect || {};
    const keys = (Array.isArray(exp.keys) ? exp.keys : []).filter(k => typeof k === 'string' && k.trim());
    const label = typeof exp.label === 'string' && exp.label.trim() ? exp.label.trim() : (keys[0] || '');
    if (!label) return null;
    const confuse = (Array.isArray(s.confuse) ? s.confuse : []).map(c => {
      if (!c) return null;
      const ck = (Array.isArray(c.keys) ? c.keys : []).filter(k => typeof k === 'string' && k.trim());
      if (!ck.length) return null;
      return { label: String(c.label || ck[0]).slice(0, 20), keys: ck.slice(0, 5), reply: '' };
    }).filter(Boolean).slice(0, 2);
    return {
      q: s.q.trim().slice(0, 160),
      dim: pick(DIMS, s.dim, 'model'),
      probe: String(s.probe || '').slice(0, 16),
      expect: { label: label.slice(0, 40), keys: keys.slice(0, 8) },
      confuse,
      tag: String(s.tag || '审题').slice(0, 6)
    };
  }).filter(Boolean);

  if (steps.length < 2) throw new Error('这道题没拆出可用的步骤，换张更清楚的照片试试');

  return {
    title: String(out.title || '拍照题').slice(0, 14),
    type: pick(TYPES, out.type, '综合'),
    grade: pick(GRADES, out.grade, fallbackGrade || '四年级'),
    level: Math.min(3, Math.max(1, parseInt(out.level, 10) || 2)),
    minutes: Math.min(20, Math.max(3, parseInt(out.minutes, 10) || 6)),
    steps: steps.slice(0, 6)
  };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS });
}

export async function onRequestPost(context) {
  const env = context.env || {};
  let payload;
  try { payload = await context.request.json(); } catch (e) { return json({ error: '请求体不是 JSON' }, 400); }

  const stem = String((payload && payload.stem) || '').trim();
  if (!stem) return json({ error: '缺少题目原文' }, 400);
  if (stem.length > 800) return json({ error: '题目太长了' }, 400);

  const cfg = resolveConfig(payload.config, env);
  if (!cfg.key) return json({ error: '还没有配置判分用的模型 Key' }, 503);

  const body = {
    model: cfg.model,
    temperature: 0.2,
    max_tokens: 1400,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: '题目原文：' + stem + '\n（如果判断得出年级，请填入 grade）' }
    ]
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 40000);
  try {
    const r = await fetch(cfg.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const raw = await r.text();
    if (!r.ok) return json({ error: '模型 HTTP ' + r.status, detail: raw.slice(0, 200) }, 502);

    const data = JSON.parse(raw);
    let text = String((((data.choices || [])[0] || {}).message || {}).content || '').trim();
    text = text.replace(/^```(?:json)?/gm, '').replace(/```$/gm, '').trim();
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return json({ error: '模型没有返回结构化的步骤' }, 502);

    const parsed = JSON.parse(m[0]);
    return json(normalize(parsed, payload.grade));
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? '拆解超时，请重试' : String((e && e.message) || e);
    return json({ error: msg }, 502);
  } finally {
    clearTimeout(timer);
  }
}
