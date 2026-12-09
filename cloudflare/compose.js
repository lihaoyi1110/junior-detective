/* ==========================================================
   Cloudflare Pages Function · POST /api/compose
   把一道题的原文拆成「一步一步的问答」，输出结构与精编题库
   完全一致（含 idk / retry / hint / l4 / confuse.reply / say），
   这样拍照生成的卷和 46 卷走同一套判分与引导逻辑。

   配置优先级与 /api/judge 一致：
     1) 请求体里的 config（家长自己填的 Key）
     2) Pages 环境变量 LLM_API_KEY / LLM_BASE_URL / LLM_MODEL

   请求：{ stem: "题目原文", grade?: "四年级" }
   返回：{ concept, tags, title, type, grade, level, minutes, steps:[...] }
   ========================================================== */

const TYPES = ['逻辑推理', '周期', '倒推', '容斥', '排列组合', '统筹', '找次品', '行程',
  '鸡兔同笼', '归一', '植树', '工程', '盈亏', '年龄', '综合'];
const GRADES = ['三年级', '四年级', '五年级', '六年级'];
const DIMS = ['reading', 'relation', 'model', 'calc', 'transfer'];
const TAGS = ['审题', '关系', '建模', '计算', '迁移'];

const SYSTEM = `你是「少年侦探社」的命题教练，负责把一道小学数学题拆成孩子能一步步走完的提问。
孩子是侦探，你只提问、不给答案；每一步他答完，系统会把你的讲解接上去。

【第一步：先判断这道题真正在考什么】
先在心里明确三件事，再动笔拆：
1. 考点（concept）：这道题的核心是哪个数量关系（例如"剩余量=总量-已走"、"假设法换脚"）。
2. 题型（type）：按下面的骨架表匹配，不要臆造题里没有的情节。
3. 解题链：从审题 → 找关系 → 建模 → 计算 → 验证，缺哪一环就补哪一环。

【题型骨架：拆步骤必须踩在这些关键节点上】
- 行程：求的是时间/速度/路程？是不是"还要/相遇/追及"？→ 三个量分别是什么 → 是否需要分段或统一速度 → 列式
- 鸡兔同笼：头数和脚数分别代表什么 → 假设全是鸡，脚数会差多少 → 每换一只差几只脚 → 兔几只 → 验算
- 工程：工作总量是"1"还是已知 → 各自效率 → 合作效率 → 时间=总量÷效率和
- 归一：先求"一份"是多少 → 再求目标份数
- 盈亏：两次分配差多少 → 总差额 ÷ 每份差 = 对象数
- 年龄：年龄差永远不变 → 倍数关系随时间变 → 列式
- 植树：两端植不植 → 间隔数=棵数-1（或+1） → 全长=间隔×间隔数
- 周期：周期多长 → 总数÷周期 → 余数落在第几个
- 倒推：从最后结果出发 → 每步用逆运算还原 → 验算
- 容斥：两部分相加 → 减去重复部分
- 排列组合：讲不讲顺序 → 分步还是分类 → 用乘法还是加法
- 统筹：哪些事能同时做 → 关键路径 → 最短时间
- 找次品：分几份 → 每次能排除多少 → 最少几次
- 逻辑推理：先找确定信息 → 假设并排除 → 得结论

【硬性要求（不满足就重写）】
1. 4 到 5 步，必须构成一条完整解题链，最后一步落到"怎么列式/怎么算"，但不得写出最终数字答案。
2. 第 1 步一定是审题（dim=reading）：问这道题在问什么、哪个词最关键。
3. 至少 1 步 dim=relation 或 model（数量关系/建模），至少 1 步 dim=calc（计算）。
4. 每一步只问一件事，口语化、不超过 40 字，像老师在旁边轻声问。
5. expect.keys 给 3-6 个孩子可能说出的同义说法，必须是短词短语（2-8 字），不能整句，不能含最终答案数字。
6. 每一步的 idk / retry / hint 必须针对这一步的具体内容，禁止"再想想""仔细读题"这类通用套话。
   - idk：孩子说不会时，给一个最小台阶，不点名答案。
   - retry：换个角度重问，不能是原句复制。
   - hint：点出这一步该看题里的哪个信息。
   - l4：最后一级台阶，把范围缩到"只差一个动作"，仍不给答案。
7. confuse 给 0-2 个，每个必须有 reply：先说出孩子把它当成了什么，再问一个更小的问题。reply 里用 {hit} 占位孩子说的那个词。
8. partial 给 1-2 个：孩子说对了方向但没落到具体对象时的回应，reply 也要具体。
9. say 是给家长的一句话（不超过 26 字），说明这一步暴露了什么、可以怎么陪。
10. tags 给 2-3 个关键词，第一个必须是这道题的核心考点短语（会用于开场白"关键线索是__"），例如"剩余量·分段计算"。
11. 相邻两步不能是同一个问题：后一步可以要求具体计算，但不能只是把前一步的算式再念一遍。
12. 同一个说法不能同时出现在 expect、partial、confuse 里——"方向对"和"答偏"必须用不同的词。

【输出】严格 JSON，不要代码块，不要多余文字：
{
  "concept": "一句话说明这道题真正在考什么",
  "tags": ["剩余量·分段计算", "速度·时间·路程"],
  "title": "不超过 12 个字的短标题",
  "type": "行程|鸡兔同笼|归一|工程|盈亏|年龄|植树|周期|倒推|容斥|排列组合|统筹|找次品|逻辑推理|综合",
  "grade": "三年级|四年级|五年级|六年级",
  "level": 1,
  "minutes": 6,
  "steps": [
    {
      "q": "第一步问什么",
      "dim": "reading|relation|model|calc|transfer",
      "probe": "这一步在训练什么（4-8 字）",
      "expect": { "label": "希望说到的概念", "keys": ["同义说法"] },
      "partial": [ { "label": "方向对但不具体", "keys": ["这类说法"], "reply": "接住方向 + 追问更小一步" } ],
      "confuse": [ { "label": "常见混淆", "keys": ["典型错误说法"], "reply": "你把它当成……？再问更小一步" } ],
      "idk": "说不会时怎么接",
      "retry": "换角度重问",
      "hint": "点出该看题里哪个信息",
      "l4": "最后一级台阶",
      "tag": "审题|关系|建模|计算|迁移",
      "say": "给家长的一句话"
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

const pick = (list, v, fb) => (list.indexOf(v) >= 0 ? v : fb);
const str = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

/* 校验 + 补齐：宁可补一句具体的台阶，也不让答题页出现空引导 */
function normalize(out, fallbackGrade) {
  const steps = (Array.isArray(out.steps) ? out.steps : []).map(s => {
    if (!s || typeof s.q !== 'string' || !s.q.trim()) return null;
    const exp = s.expect || {};
    const keys = (Array.isArray(exp.keys) ? exp.keys : [])
      .map(k => str(k, 18)).filter(Boolean).slice(0, 8);
    const label = str(exp.label, 40) || keys[0];
    if (!label) return null;

    const probe = str(s.probe, 16);
    const q = str(s.q, 120);

    const partial = (Array.isArray(s.partial) ? s.partial : []).map(p => {
      if (!p) return null;
      const pk = (Array.isArray(p.keys) ? p.keys : []).map(k => str(k, 18)).filter(Boolean).slice(0, 5);
      if (!pk.length) return null;
      return {
        label: str(p.label, 20) || pk[0],
        keys: pk,
        reply: str(p.reply, 120) || ('方向是对的，' + (probe ? '这一步只做一件事：' + probe + '。' : '再往下说一句。') + q)
      };
    }).filter(Boolean).slice(0, 2);

    const confuse = (Array.isArray(s.confuse) ? s.confuse : []).map(c => {
      if (!c) return null;
      const ck = (Array.isArray(c.keys) ? c.keys : []).map(k => str(k, 18)).filter(Boolean).slice(0, 5);
      if (!ck.length) return null;
      const clabel = str(c.label, 20) || ck[0];
      return {
        label: clabel,
        keys: ck,
        /* 必须点出"当成什么"，否则判分后只剩一句干巴巴的追问 */
        reply: str(c.reply, 140) || ('你说的“{hit}”其实是另一回事。这一步要的是“' + label + '”。' + q)
      };
    }).filter(Boolean).slice(0, 2);

    /* 关键词去重：同一个说法不能既算"方向对"又算"混淆"。
       判分引擎先查 confuse，重复会让说对方向的孩子被误判成答偏。 */
    const expectKeys = keys.slice();
    const partialKeys = [];
    partial.forEach(p => p.keys.forEach(k => partialKeys.push(k)));
    const blocked = {};
    expectKeys.concat(partialKeys).forEach(k => { blocked[k] = true; });
    const cleanConfuse = confuse.map(c => {
      const remain = c.keys.filter(k => !blocked[k]);
      return remain.length ? { label: c.label, keys: remain, reply: c.reply } : null;
    }).filter(Boolean);

    return {
      q,
      dim: pick(DIMS, s.dim, 'model'),
      probe,
      expect: { label, keys },
      partial,
      confuse: cleanConfuse,
      /* 孩子说不会 / 再试一次 / 提示 / 最后一级台阶：缺了就补成针对本步的话 */
      idk: str(s.idk, 120) || ('没关系，先只想一件事：' + (probe || label) + '。'),
      retry: str(s.retry, 120) || ('换个问法：' + q),
      hint: str(s.hint, 120) || ('回到题目里，找和“' + label + '”有关的那句话。'),
      l4: str(s.l4, 120) || ('只差一个动作：把“' + label + '”写出来就行。'),
      tag: pick(TAGS, s.tag, '审题'),
      say: str(s.say, 40)
    };
  }).filter(Boolean);

  if (steps.length < 3) throw new Error('这道题没拆出足够完整的步骤，换张更清楚的照片，或把题目文字改通顺再试');

  /* 结构校正：保证审题在前、计算在后，判分维度才有意义 */
  steps[0].dim = 'reading';
  steps[0].tag = '审题';
  if (!steps.some(s => s.dim === 'calc')) steps[steps.length - 1].dim = 'calc';

  const tags = (Array.isArray(out.tags) ? out.tags : [])
    .map(t => str(t, 16)).filter(Boolean).slice(0, 3);
  if (!tags.length) tags.push(pick(TYPES, out.type, '综合'));

  return {
    concept: str(out.concept, 120) || ('这道题考的是“' + tags[0] + '”。'),
    tags,
    title: str(out.title, 14) || '拍照题',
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

export async function onRequestGet() {
  return json({ error: '请用 POST，请求体为 { stem }' }, 405);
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
    max_tokens: 2600,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: '题目原文：' + stem + '\n（如果判断得出年级，请填 grade）' }
    ]
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const r = await fetch(cfg.base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const raw = await r.text();
    if (!r.ok) {
      if (r.status === 429) return json({ error: '模型有点拥挤，等几秒再试一次' }, 429);
      return json({ error: '模型 HTTP ' + r.status, detail: raw.slice(0, 200) }, 502);
    }

    const data = JSON.parse(raw);
    const choice = ((data.choices || [])[0] || {});
    /* 长输出偶尔被截断：finish_reason=length 时也先尽量解析 */
    let text = String((choice.message || {}).content || '').trim();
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
