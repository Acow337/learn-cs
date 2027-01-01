# 底层线路图

用动画复习计算机基础的网站。已通车五条线：**计算机网络** 16 站、**后端基础** 16 站、**操作系统** 12 站、**运维与 DevOps** 17 站、**场景题** 14 站，一共 75 站、327 个演示、440 组拷打。
Agent 开发线已经画在图上，还没开工。

## 怎么打开

在访达里双击 `index.html`，用 Chrome、Edge 或 Safari 打开。不用安装，不用联网。

如果页面提示「还没加载出来」，说明你用的是某个软件的内置预览，它不允许网页读取旁边的脚本，换成浏览器打开即可。

复习进度存在当前浏览器里，清除浏览器数据会丢，换浏览器不会同步。

## 怎么复习

1. **先看「一分钟速记」**，知道这一站要记住什么。
2. **播动画**。每一步都可以停下、后退、改选项，比如把某个包弄丢，看会发生什么。
3. **做「辨真假」**，专挑流传很广的错误说法。
4. **过「拷打」**。先自己说一遍，再展开参考答案和追问，然后自评。
5. **每天打开「今日复习」**。自评过的题会按 1、3、7、15、30、60 天的间隔再次出现。
6. **做场景题**（棕色环线）。先看题面，自己说两分钟，再去走「模拟面试」：每一轮选一个做法，看上线后会发生什么。最后对照「两分钟版本」。
7. **面试前**用「随机拷打」限时作答，用「速查表」扫一遍全部速记。场景题给 3 分钟，其他题给 90 秒。

| 按键 | 作用 |
| --- | --- |
| `←` `→` | 动画上一步 / 下一步（先点一下动画） |
| 空格 | 播放 / 暂停 |
| `Esc` | 退出放大 |
| `/` 或 `⌘K` | 搜索 |

手机上点动画右上角的放大按钮，可以横屏看全图。

## 文件在哪

```text
index.html            入口，按顺序引入下面的脚本
content/lines.js      六条线的信息，首页线路图的坐标
content/net/          计算机网络，一站一个文件
content/backend/      后端基础，一站一个文件
content/os/           操作系统，一站一个文件
content/ops/          运维与 DevOps，一站一个文件
content/case/         场景题，一题一个文件
assets/js/core.js     正文解析、代码高亮、存储、间隔重复
assets/js/scene.js    动画舞台：图形、飞行、时序图、可暂停的时钟
assets/js/demo.js     三种演示的外壳：分步动画、仿真、动手
assets/js/quest.js    模拟面试：一轮一轮地选做法
assets/js/app.js      路由、首页、章节页、拷打、复习、速查、搜索
assets/css/           样式，颜色都是变量，深浅色各一套
tools/selftest.js     开发用的自检，网站本身不加载它
```

## 加一站

**第一步**，新建一个文件，例如 `content/agent/01-tools.js`：

```js
(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'agent-tools', line: 'A', no: 1, freq: 3,         // freq：面试出现率 1 到 3
    name: '工具调用：让模型动手', short: '工具调用',         // short 不超过 8 个字，显示在线路图上
    en: 'Tool Use', kw: '工具调用 函数调用 MCP',            // kw 给搜索用
    sum: '模型只会输出文字，它是怎么查到天气的。',
    lead: '开场白，支持 **粗体**。',
    tldr: ['一分钟速记第一条', '第二条'],
    body: String.raw`
## 一次工具调用的往返

正文。==重点用荧光笔==，行内代码写成 {get_weather}，跳到别的站写 [线程池](#threads)。

@demo agent-tool-trip
`,
    myths: [{ s: '一个常见说法', v: false, w: '为什么不对' }],
    qa: [{ lv: 3, q: '面试题', a: '参考答案', f: [{ q: '追问', a: '回答' }] }],   // lv：3 高频 2 常考 1 深挖
    refs: [['出处的名字', 'https://example.com/']],
  });

  CS.demo('agent-tool-trip', {                             // 演示的 id 全站唯一
    title: '工具调用的一次往返', size: [920, 300], intro: '点播放，看谁在什么时候做事。',
    setup(s) {
      s.n.app = s.box(200, 150, 180, 80, { label: '你的程序', tone: 'blue' });
      s.n.llm = s.box(720, 150, 180, 80, { label: '模型', tone: 'orange' });
    },
    steps: [
      { t: '模型说：我想调用工具', d: '它只输出工具名和参数，并不会真的执行。', async run(s) { await s.fly(s.n.llm, s.n.app, { label: 'get_weather', tone: 'orange' }); s.n.app.pulse(); } },
      { t: '程序执行，把结果交回去', d: '执行工具的是你的代码，结果作为新的输入发给模型。', async run(s) { await s.fly(s.n.app, s.n.llm, { label: '26 度', tone: 'green' }); } },
    ],
  });
})();
```

**第二步**，在 `index.html` 里照着其他章节加一行 `<script src="content/agent/01-tools.js"></script>`。

**第三步**，只在给一条新线加第一站时需要：打开 `content/lines.js`，

- 在 `CS.line({ id: 'A', … })` 里去掉 `plan`，改掉 `sum` 里的「规划中」；
- 按站数重画 `CS.map.d.A` 这条路径，别和已有的站名重叠；
- 在 `CS.map.st` 里加上这条线每一站的坐标，格式是 `A: [[x, y, 标签位置], …]`，`t` 上、`b` 下、`r` 右、`l` 左，两个字母是斜角，比如 `tr` 右上；
- 删掉 `CS.map.plan` 里对应的虚线站，换乘站写在 `CS.map.xfer`。

### 加一道场景题

写法和其他站一样，文件放在 `content/case/`，`line` 写 `'S'`，再多写两项：

```js
ask: '「用户说接口变慢了，你怎么查？」',          // 题面，显示在开场白上面，记得带引号
uses: ['mysql-index', 'cache'],                  // 会用到哪些站。那些站的页面底部也会自动出现这道题
```

正文按这个顺序写：先问清楚、算一算、主要做法、难点、出错了怎么兜底、`## 模拟面试`，最后用 `:::say 两分钟版本` 收尾。

## 正文写法

| 写法 | 效果 |
| --- | --- |
| `{代码}` `**粗体**` `==荧光==` `[文字](#章节id)` | 行内格式 |
| `## 标题` | 一个「出口」，自动编号 A、B、C |
| `### 标题` `- 列表` `1. 列表` `\| 表格 \|` `> 公式` | 和 Markdown 一样 |
| `~~~java 标题` … `~~~` | 代码块，支持 java go js python c sql bash lua yaml nginx dockerfile http json redis |
| `:::warn 标题` … `:::` | 提示框，可用 tip warn deep case key why think say，其中 deep 默认折叠，say 是能直接照着说的回答 |
| `@demo id` | 插入一个动画 |
| `@fields id` | 插入一张协议头位图 |

正文放在反引号里，所以正文中不能再出现反引号；要写 `${}` 时写成 `${'$'}{}`。

## 三种演示

- **分步动画**：`steps` 数组，每一步有标题 `t`、解说 `d` 和 `run(s)`。加 `options` 就有切换按钮，`steps` 和 `setup` 能拿到选中的值。
- **实时仿真**：`type: 'sim'`，写 `init(s, v, api)` 和 `tick(s, dt, v, api)`，用 `controls` 声明滑块和按钮，用 `stats` 声明数字。更新数字写 `api.stat(键, 值)`，第三个参数可以顺带换颜色，比如「正常」绿、「死锁」红。如果画面只在点按钮时才变，加上 `play: false`，就不会出现播放按钮。
- **动手**：`type: 'widget'`，写 `mount(root, api)`，里面是普通的 HTML 交互。

还有一种现成的「动手」，叫**模拟面试**，只写题目和选项就行：

```js
CS.quest('case-demo-quest', {
  title: '让接口快起来',
  rounds: [
    { q: '「面试官说的话」', opts: [
      { t: '最好的做法', s: 2, big: '3 秒变成 20 毫秒', r: '上线后发生了什么，为什么。' },   // s：2 最好 1 能用 0 会出事
      { t: '能用的做法', s: 1, big: '快了一半', r: '好在哪里，差在哪里。' },
      { t: '会出事的做法', s: 0, big: '没有变化', r: '问题出在哪里。' },
    ] },
  ],
  end: '一句话总结。',
});
```

每一轮刚好一个 `s: 2`。显示时会自动打乱顺序，不用自己排。

想做类似的效果，直接抄一个现成的最快：

| 想要 | 参考 |
| --- | --- |
| 两端来回发包的时序图 | `content/net/06-tcp-handshake.js` |
| 会丢包、能点击的仿真 | `content/net/08-tcp-reliable.js` |
| 曲线图 | `content/net/09-tcp-congestion.js` |
| 树的分裂与生长 | `content/backend/05-mysql-index.js` |
| 多节点投票与分区 | `content/backend/12-distributed.js` |
| 协议头位图 | `content/net/04-ip-routing.js` |
| 甘特图、能改输入的算法对比 | `content/os/03-sched.js`、`content/os/08-paging.js` |
| 能敲命令的小终端 | `content/os/10-fs.js` |
| 看输出猜病根的小测验 | `content/os/12-debug.js`；只填题目就能用的 `CS.caseQuiz` 在 `content/ops/06-k8s.js` |
| 不停对账的循环，能拔电源、能关掉控制面 | `content/ops/06-k8s.js`、`content/ops/10-iac.js` |
| 真的能敲的命令流水线 | `content/ops/11-linux.js` |
| 拖动滑块重算的曲线和告警 | `content/ops/13-metrics.js`、`content/ops/15-sre.js` |
| 写一条规则，马上看它放行了谁 | `content/ops/16-security.js` |
| 能点格子的状态机、会转的时间轮 | `content/case/05-pay.js`、`content/case/04-timeout.js` |
| 能点击的地图、柱状图 | `content/case/14-mini.js` |

舞台上可用的图形：`box` `panel` `host` `chip` `text` `packet` `line` `path` `link` `cells` `table` `plot` `group`。
动作：`await s.fly(从, 到, {label, tone})`、`await s.arrow(…)`、`await s.wait(毫秒)`、`await s.tween(毫秒, t => …)`。
颜色有固定含义：blue 客户端和请求，orange 服务端和响应，green 成功，red 错误和丢失，yellow 重点，purple 密钥和元数据，gray 次要。

## 改完自检

在浏览器里打开网站，打开开发者工具的控制台，先执行：

```js
document.head.append(Object.assign(document.createElement('script'), { src: 'tools/selftest.js' }))
```

再执行：

```js
await CS.selftest()              // 检查全部演示，也可以传 ['os-gantt'] 只查一个
```

它会把每个演示的每个选项、每一步都跑一遍，报告抛错、文字重叠、超出画面和失效的站内链接。
