/* ==========================================================
   少年侦探社 · 小程序入口
   不依赖云开发：所有 AI 调用直接走 Cloudflare Pages HTTPS 接口。
   这里只做最基础的环境检查，失败不影响后续页面渲染。
   ========================================================== */
App({
  globalData: {
    launchError: ''
  },

  onLaunch() {
    /* 没有需要全局初始化的东西了。
       判分与语音识别都通过 utils/model.js 的 wx.request 调 Pages Functions，
       家长配置存在本机 wx.setStorageSync，不上服务器。 */
  }
});
