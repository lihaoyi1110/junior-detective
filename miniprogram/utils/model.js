/* ==========================================================
   模型接入层（小程序）
   不再依赖云开发，直接调 Cloudflare Pages 的 HTTPS 接口：
     POST /api/judge        判分
     GET  /api/model-config 部署端默认 base / model / configured（不含 Key）
     POST /api/model-test   测试家长填的 Key 是否可用

   家长的 Key 只存本机 wx.setStorageSync（等价于 localStorage），
   每次请求附带在 config 字段，服务器优先用它，没填则用部署端默认 Key。

   网络失败时返回 null，让上层（case.js）退化为本地规则引擎。
   ========================================================== */

const API_BASE = 'https://junior-detective.pages.dev';
const LS_PARENT = 'detective_model_parent';
const TIMEOUT = 12000;

function readParent() {
  try { return wx.getStorageSync(LS_PARENT) || null; } catch (e) { return null; }
}
function writeParent(o) {
  try {
    if (!o) wx.removeStorageSync(LS_PARENT);
    else wx.setStorageSync(LS_PARENT, o);
  } catch (e) { /* 存不进去时静默失败 */ }
}

/* 通用请求：带超时，失败 reject，让上层决定怎么降级 */
function request(path, data, timeout, method) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error('请求超时'));
    }, timeout || TIMEOUT);

    wx.request({
      url: API_BASE + path,
      method: method || 'POST',
      data: data || {},
      header: { 'Content-Type': 'application/json' },
      success(res) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
        else reject(new Error((res.data && res.data.error) || ('HTTP ' + res.statusCode)));
      },
      fail(err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error(err.errMsg || '网络错误'));
      }
    });
  });
}

const Model = {
  /* 现在不依赖云开发，任何网络环境都可以试；失败由 judge() 自己吞掉 */
  enabled() { return true; },

  /* 判分：把家长 localStorage 里的 config 塞进 payload.config */
  async judge(payload) {
    const p = readParent();
    if (p && (p.base || p.model || p.key)) {
      payload = Object.assign({}, payload, {
        config: {
          base: (p.base || '').trim(),
          model: (p.model || '').trim(),
          key: (p.key || '').trim()
        }
      });
    }
    try {
      const d = await request('/api/judge', payload);
      if (!d || !d.verdict) return null;
      return d;
    } catch (e) {
      return null;  /* 失败时上层用本地规则 */
    }
  },

  /* 家长端：查看部署端默认配置（不含 Key） */
  async config() {
    try {
      return await request('/api/model-config', null, 6000, 'GET');
    } catch (e) {
      return null;
    }
  },

  /* 家长端：保存配置。只写本机，不发服务器 */
  async save(cfg) {
    const clean = {
      base: (cfg.base || '').trim(),
      model: (cfg.model || '').trim(),
      key: (cfg.key || '').trim()
    };
    /* 全空表示清除家长配置 */
    if (!clean.base && !clean.model && !clean.key) writeParent(null);
    else writeParent(clean);
    return { ok: true };
  },

  /* 家长端：测试连接。把待保存的 base/model/key 直接发给 Pages 端跑一次 ping */
  async test(cfg) {
    const d = await request('/api/model-test', {
      base: (cfg.base || '').trim(),
      model: (cfg.model || '').trim(),
      key: (cfg.key || '').trim()
    }, 15000);
    if (!d || !d.ok) throw new Error((d && d.error) || '连接失败');
    return d;
  },

  /* 给上层调试用：当前生效的家长配置 */
  parent() { return readParent(); },
  clearParent() { writeParent(null); }
};

module.exports = Model;
