# 粒子圣诞树

用 three.js 写的 20 秒圣诞树动画，网页里实时渲染，也可以导出 1080p 60 帧 MP4。

在线观看：https://junsuner.github.io/christmas-tree-animation/

- `docs/scene.js`：场景，画面只由时间决定
- `docs/player.js`：网页实时播放，设备跑不动时自动降低分辨率
- `docs/vendor/`：three.js（MIT）和 Great Vibes 字体（OFL）
- `render.mjs`：无头浏览器逐帧渲染，ffmpeg 编码成 MP4

```
npm install
node render.mjs video --workers 3
```

需要 ffmpeg 和 Edge/Chrome（路径可用环境变量 `BROWSER_PATH` 指定）。
