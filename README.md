# 粒子圣诞树

用 three.js 逐帧渲染的 20 秒圣诞树动画，1080p 60 帧。

- `docs/`：GitHub Pages 网页和视频（无声）
- `scene.js`：场景，画面只由时间决定
- `render.mjs`：无头浏览器渲染，ffmpeg 编码

```
npm install
node render.mjs video --workers 3
```

需要 ffmpeg 和 Edge/Chrome（路径可用环境变量 `BROWSER_PATH` 指定）。
