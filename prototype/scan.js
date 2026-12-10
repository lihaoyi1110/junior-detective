/* ==========================================================
   拍照识题
   手机端：调系统相机 / 相册（input capture），权限由系统弹窗处理
   电脑端：没有摄像头也能用——选择文件或把图片拖进来

   流程：选图 → 压缩 → /api/ocr 认字 → 可手动改 → /api/compose 拆步骤
        → 生成一份临时案卷，直接进答题页
   ========================================================== */
(function(){
  const LS = 'detective_scan_cases';
  const MAX_EDGE = 1600;   /* 长边像素，够认字又不至于传太大 */
  const QUALITY = 0.82;

  let state = null;   /* { img, dataUrl, text, busy, err, step } */

  /* ---------- 历史拍照题：并进题库，保证错题本和家长报告找得到 ---------- */
  function loadSaved(){
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(LS) || '[]'); } catch(e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    const have = {};
    (window.CASES || []).forEach(c => { have[c.id] = true; });
    arr.forEach(c => {
      if (c && c.id && !have[c.id]) { window.CASES.push(c); have[c.id] = true; }
    });
  }
  function saveCase(c){
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(LS) || '[]'); } catch(e) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    arr.push(c);
    /* 最多留 30 份，避免 localStorage 撑爆 */
    localStorage.setItem(LS, JSON.stringify(arr.slice(-30)));
  }

  /* 删除一道自拟题：内存和本机存储一起清掉，已产生的练习记录不动 */
  function remove(id){
    const i = (window.CASES || []).findIndex(c => c && c.id === id);
    if (i >= 0) window.CASES.splice(i, 1);
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(LS) || '[]'); } catch(e) { arr = []; }
    if (Array.isArray(arr)){
      localStorage.setItem(LS, JSON.stringify(arr.filter(c => c && c.id !== id)));
    }
  }
  loadSaved();

  function isDesktop(){
    try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; }
    catch(e) { return false; }
  }

  /* ---------- 图片压缩：手机原图动辄 5MB，压到 300KB 左右 ---------- */
  function compress(file){
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try{
          const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d');
          ctx.fillStyle = '#fff';                 /* 透明 PNG 转 JPEG 时垫白，避免变黑 */
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          resolve(cv.toDataURL('image/jpeg', QUALITY));
        }catch(e){ URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('这张图读不出来，换一张试试')); };
      img.src = url;
    });
  }

  async function post(path, body){
    const r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    let d = {};
    try { d = await r.json(); } catch(e) {}
    if (!r.ok || d.error) throw new Error(d.error || ('网络错误 ' + r.status));
    return d;
  }

  /* ---------- 界面 ---------- */
  function mount(){
    const el = document.createElement('div');
    el.className = 'scanye';
    el.innerHTML = '<div class="scansheet">'
      + '<div class="scan-head"><span class="mono">新案卷 · 拍照识题</span>'
      + '<button class="scan-x" aria-label="关闭">×</button></div>'
      + '<div class="scan-body"></div>'
      + '</div>';
    document.body.appendChild(el);
    el.querySelector('.scan-x').onclick = close;
    /* 点遮罩空白处也关闭，但正在识别时不让关 */
    el.addEventListener('click', e => {
      if (e.target === el && !(state && state.busy)) close();
    });
    return el;
  }

  function el(){ return document.querySelector('.scanye'); }

  function close(){
    const e = el();
    if (e) e.remove();
    state = null;
  }

  function paint(){
    const e = el();
    if (!e || !state) return;
    const body = e.querySelector('.scan-body');
    const desktop = isDesktop();

    if (state.busy){
      body.innerHTML = '<div class="scan-wait"><div class="dots3"><i></i><i></i><i></i></div>'
        + '<p>' + state.busy + '</p></div>';
      return;
    }

    if (state.preview){
      const c = state.preview;
      body.innerHTML = '<div class="scan-tip">这道题考的是：<b>' + esc(c.concept) + '</b></div>'
        + '<div class="scan-meta"><span class="mini">' + esc(c.type) + '</span>'
        + '<span class="mini">' + esc(c.grade) + '</span>'
        + '<span class="mini">L' + c.level + '</span>'
        + '<span class="mini">' + c.steps.length + ' 问</span></div>'
        + '<ol class="scan-steps">'
        + c.steps.map((s, i) => '<li><span class="mono">' + (i + 1) + '</span>'
            + '<span>' + esc(s.q) + '</span></li>').join('')
        + '</ol>'
        + (state.err ? '<div class="scan-err">' + esc(state.err) + '</div>' : '')
        + '<div class="scan-acts">'
        + '<button class="btn ghost" data-again>重拍 / 换一道</button>'
        + '<button class="btn" data-start>开始答题 →</button>'
        + '</div>'
        + '<p class="scan-foot">如果上面这步问得不对，先换一张或改题目文字重来，别让孩子按错的思路走。</p>';
      body.querySelector('[data-again]').onclick = () => { state = {}; paint(); };
      body.querySelector('[data-start]').onclick = () => {
        const cc = state.preview;
        try{
          saveCase(cc);
          window.CASES.push(cc);
        }catch(e){}
        close();
        if (window.UI && UI.toast) UI.toast('案卷生成好了，开始吧');
        window.CaseView.openDynamic(cc);
      };
      return;
    }

    if (state.text != null){
      /* 第二步：认完字（或直接手打），允许改，再拆解 */
      body.innerHTML = '<div class="scan-tip">'
        + (state.manual ? '把题目文字贴进来，数字和单位别漏：' : '认出来的题是这样，有错字可以直接改：')
        + '</div>'
        + '<textarea class="scan-ta" rows="5" placeholder="例如：鸡和兔一共20个头，60只脚，各几只？">'
        + esc(state.text) + '</textarea>'
        + (state.err ? '<div class="scan-err">' + esc(state.err) + '</div>' : '')
        + '<div class="scan-acts">'
        + (state.manual ? '' : '<button class="btn ghost" data-back>换一张</button>')
        + '<button class="btn" data-compose>让华生拆成几步 →</button>'
        + '</div>';
      const ta = body.querySelector('.scan-ta');
      ta.oninput = () => { state.text = ta.value; };
      const back = body.querySelector('[data-back]');
      if (back) back.onclick = () => { state = {}; paint(); };
      body.querySelector('[data-compose]').onclick = compose;
      return;
    }

    if (state.dataUrl){
      /* 已选图，等确认 */
      body.innerHTML = '<div class="scan-prev"><img src="' + state.dataUrl + '" alt="待识别的题目"></div>'
        + (state.err ? '<div class="scan-err">' + esc(state.err) + '</div>' : '')
        + '<div class="scan-acts">'
        + '<button class="btn ghost" data-pick>重拍 / 换一张</button>'
        + '<button class="btn" data-ocr>开始识别 →</button>'
        + '</div>';
      body.querySelector('[data-ocr]').onclick = ocr;
      body.querySelector('[data-pick]').onclick = () => { state = { }; paint(); };
      return;
    }

    /* 第一步：选图 */
    body.innerHTML = ''
      + '<div class="scan-tip">把作业本上的题拍清楚，只拍一道题。'
      + (desktop ? '电脑上可以选图片文件，也可以直接把图拖进来。' : '') + '</div>'
      + (state.err ? '<div class="scan-err">' + esc(state.err) + '</div>' : '')
      + '<div class="scan-drop' + (desktop ? '' : ' touch') + '" data-drop>'
      +   '<span class="scan-drop-ico">◫</span>'
      +   '<span class="scan-drop-t">' + (desktop ? '把图片拖到这里' : '用相机拍一张') + '</span>'
      + (desktop ? '<span class="scan-drop-s">或点下面按钮选择文件</span>' : '')
      + '</div>'
      + '<div class="scan-acts col">'
      + (desktop ? '' : '<label class="btn" data-cam>打开相机<input type="file" accept="image/*" capture="environment" hidden></label>')
      + '<label class="btn ghost" data-alb>' + (desktop ? '选择图片文件' : '从相册选') + '<input type="file" accept="image/*" hidden></label>'
      + '</div>'
      + '<p class="scan-foot">照片只用来认字，识别完即丢弃，不保存。'
      + (desktop ? '' : '如果相机打不开，检查一下浏览器的相机权限，或改用相册。') + '</p>'
      + '<button class="linkbtn" data-manual>没有照片？直接输入题目文字 →</button>';

    const firstInput = body.querySelector('[data-cam] input') || body.querySelector('[data-alb] input');
    const bindPick = input => { if (input) input.onchange = e => pickFile(e.target.files[0]); };
    bindPick(body.querySelector('[data-cam] input'));
    bindPick(body.querySelector('[data-alb] input'));

    const drop = body.querySelector('[data-drop]');
    if (desktop && drop){
      drop.onclick = () => { if (firstInput) firstInput.click(); };
      drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
      drop.ondragleave = () => drop.classList.remove('over');
      drop.ondrop = e => {
        e.preventDefault();
        drop.classList.remove('over');
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) pickFile(f);
      };
    }

    /* 兜底：摄像头/相册都不可用，或题目本来就在电脑上，直接手打 */
    const manual = body.querySelector('[data-manual]');
    if (manual) manual.onclick = () => { state = { text: '', manual: true }; paint(); };
  }

  async function pickFile(file){
    if (!file) return;
    if (!/^image\//.test(file.type)) { state = { err: '请选择图片文件' }; paint(); return; }
    state = { busy: '正在处理图片…' };
    paint();
    try{
      const dataUrl = await compress(file);
      state = { dataUrl };
    }catch(e){
      state = { err: e.message || '图片处理失败' };
    }
    paint();
  }

  async function ocr(){
    if (!state || !state.dataUrl) return;
    const img = state.dataUrl;
    state = { busy: '正在看图认字…' };
    paint();
    try{
      const d = await post('/api/ocr', { image: img });
      state = { dataUrl: img, text: d.text || '' };
    }catch(e){
      state = { dataUrl: img, err: e.message || '识别失败' };
    }
    paint();
  }

  async function compose(){
    if (!state || state.text == null) return;
    if (!String(state.text).trim()){
      state.err = '先把题目文字写上，再让华生拆';
      paint();
      return;
    }
    const text = state.text.trim();
    const img = state.dataUrl;
    const manual = !!state.manual;
    state = { busy: '正在拆成一步一步…' };
    paint();
    try{
      const d = await post('/api/compose', { stem: text });
      const c = {
        id: 'x' + Date.now(),
        no: '自拟 ' + (new Date().getMonth() + 1) + '/' + new Date().getDate(),
        source: 'scan',
        level: d.level || 2,
        type: d.type || '综合',
        grade: d.grade || '四年级',
        minutes: d.minutes || 6,
        title: d.title || '自拟题',
        concept: d.concept || '',
        stem: text,
        /* 第一个 tag 会出现在开场白「关键线索是__」，必须是有意义的考点 */
        tags: (d.tags && d.tags.length) ? d.tags : [d.type || '综合'],
        independentSay: ['这题是他自己出的，从头推完了一遍。', '可以再问他：换个条件会不会变。'],
        steps: (d.steps || []).map(s => ({
          q: s.q,
          dim: s.dim,
          probe: s.probe,
          expect: s.expect,
          partial: s.partial || [],
          confuse: s.confuse || [],
          idk: s.idk || '',
          retry: s.retry || '',
          hint: s.hint || '',
          l4: s.l4 || '',
          tag: s.tag || '审题',
          say: s.say || ''
        }))
      };
      if (!c.steps.length) throw new Error('没拆出步骤，换张更清楚的照片试试');
      state = { preview: c };
    }catch(e){
      state = { dataUrl: img, text: text, manual: manual, err: e.message || '拆解失败' };
    }
    paint();
  }

  function esc(s){
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function open(){
    if (el()) return;
    state = {};
    mount();
    paint();
  }

  window.ScanView = { open, remove };
})();
