# 粒子圣诞树

用 three.js 写的 20 秒圣诞树动画，网页里实时渲染，也可以导出 1080p 60 帧 MP4。

在线观看：https://junsuner.github.io/christmas-tree-animation/

- `src/scene.js`：场景，画面只由时间决定
- `src/player.js`：网页实时播放，适配手机竖屏，设备跑不动时自动降低分辨率和粒子数
- `docs/`：网页，`app.js` 由 `npm run build` 从 `src/` 打包（含 three.js，MIT；Great Vibes 字体，OFL）
- `render.mjs`：无头浏览器逐帧渲染，ffmpeg 编码成 MP4

```
npm install
npm run build
node render.mjs video --workers 3
```

需要 ffmpeg 和 Edge/Chrome（路径可用环境变量 `BROWSER_PATH` 指定）。
