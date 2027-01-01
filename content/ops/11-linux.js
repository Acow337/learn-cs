(() => {
  const CS = window.CS, { el } = CS;

  CS.chapter({
    id: 'ops-linux', line: 'D', no: 11, freq: 3,
    name: 'Linux 日常运维与 Shell', short: 'Linux 与 Shell', en: 'Linux Operations & Shell', kw: 'grep awk sed sort uniq cut head tail wc 管道 日志分析 systemd systemctl journalctl unit Restart StartLimitBurst cron crontab 定时任务 flock df du lsof inode 磁盘满 chmod 755 644 600 权限 sticky umask sudo SSH 公钥 私钥 跳板机 端口转发 ProxyJump nohup set -euo pipefail trap shellcheck',
    sum: '几条命令连起来看日志，让程序一直活着，磁盘满了知道先查什么。',
    lead: '平台再高级，出事的时候，你面对的往往还是一个光标在闪的终端。这一站不背参数，只练==真正会用到的那几招==：用一条流水线从日志里挖出答案，让程序挂了自己爬起来，磁盘满了不慌。',
    tldr: [
      '统计日志的万能五步：取出一列 → {sort} → {uniq -c} → {sort -rn} → {head}。',
      '{uniq} 只合并==相邻==的重复行，所以前面一定要先 {sort}。',
      '常驻的程序交给 **systemd**：开机自启、挂了重启、日志统一收。别用 {nohup}。',
      '{Restart=always} 也会放弃：默认 ==10 秒内启动超过 5 次==，就不再重启。',
      'cron 里「日」和「星期」都写了，是==「或」==不是「且」；环境变量和你登录时也不一样。',
      '磁盘满了：{df -h} 看空间，{df -i} 看 inode，{du} 找大目录，{lsof +L1} 找==删了却没释放==的。',
      '目录的 {x} 是「能不能进去」，{w} 是「能不能新建和==删除==里面的文件」。',
      'SSH 公钥登录：私钥==从不离开自己的电脑==，只用它签个名，服务器拿公钥验证。',
    ],
    body: String.raw`
## 从日志里挖答案：一条流水线

Shell 的精髓只有一个字符：竖线 {|}。每个命令只做一件小事，==前一个的输出，就是后一个的输入==。下面是真的能敲的，改一改命令，看每一段变成什么样。

@demo ops-pipe

| 命令 | 干什么 | 常用的 |
|---|---|---|
| {grep} | 挑出==符合条件的行== | {-v} 反过来，{-i} 不分大小写，{-c} 只数数，{-E} 扩展正则 |
| {awk} | 按==列==处理，能算数 | {'{print $1}'}，{'$9 >= 500'}，{END} 里输出合计 |
| {cut} | 按分隔符切，取几段 | {-d: -f2,3} |
| {sort} | 排序 | {-n} 按数字，{-r} 倒过来，{-k2} 按第 2 列 |
| {uniq} | 合并==相邻==的重复行 | {-c} 顺便数个数 |
| {sed} | 替换、删行 | {'s/旧/新/g'}，{-n '5,10p'} |
| {head} {tail} | 开头、末尾几行 | {tail -f} 一直盯着看 |

:::key 一半的日志问题，用同一个套路
{取出一列 | sort | uniq -c | sort -rn | head}

为什么中间要先排一次序？因为 {uniq} 只看==上一行和这一行==是不是一样。不排序，同一个 IP 隔开出现三次，就会被数成三个。
:::

## 让程序一直活着：systemd

用 {nohup java -jar app.jar &} 启动的程序，机器一重启就没了，崩了也没人管。正经做法是写一个服务文件，交给 systemd：

~~~ini /etc/systemd/system/web.service
[Unit]
Description=My web server
After=network-online.target
Wants=network-online.target

[Service]
# 不要用 root 跑
User=app
ExecStart=/opt/web/bin/server
# 不管怎么退出的，都重新启动；隔 5 秒再启动，默认只有 0.1 秒
Restart=always
RestartSec=5
# 最多打开多少文件和连接
LimitNOFILE=65535

[Install]
# 开机自动启动
WantedBy=multi-user.target
~~~

注意：这种文件里的注释==必须单独占一行==。写在一行的末尾，会被当成值的一部分。

| 想做什么 | 命令 |
|---|---|
| 改了服务文件，让它重新读 | {systemctl daemon-reload} |
| 开机自启，并且现在就启动 | {systemctl enable --now web} |
| 看状态和最近几行日志 | {systemctl status web} |
| 盯着日志看 | {journalctl -u web -f} |
| 看最近一小时的错误 | {journalctl -u web --since "1 hour ago" -p err} |
| 看上一次开机时的日志 | {journalctl -b -1} |

写了 {Restart=always}，就一定会一直重启吗？动手看看：

@demo ops-restart

## 定时任务：cron 的五个坑

@demo ops-cron

1. **日和星期是「或」**。{0 0 13 * 5} 不是「13 号并且星期五」，而是==每个 13 号，加上每个星期五==。
2. **环境不一样**。cron 里的 {PATH} 很短，也不会读你的 {.bashrc}。手动能跑、定时就报 {command not found}，多半是它。命令写==完整路径==。
3. **百分号有特殊含义**。{%} 会被当成换行，写 {date +%F} 要写成 {date +\%F}。
4. **上一次没跑完，下一次又来了**。用 {flock -n /tmp/job.lock 命令}，拿不到锁就直接退出。
5. **失败了没人知道**。输出默认发成本机的邮件，没有人看。==任务成功以后去报个到==，监控发现「该报到却没来」就告警。

:::deep 现在还有别的选择吗
**systemd timer**：日志自动进 journalctl；设置 {Persistent=true}，关机错过的那次，开机后会补上。

**Kubernetes CronJob**：{concurrencyPolicy: Forbid} 防止重叠；多台机器也只跑一份。

单机小任务，cron 依然最简单。==多台机器都装了同一份 crontab，任务就会跑好几遍==，这时要换成有统一调度的方案。
:::

## 磁盘满了，你来处理

服务突然大量报错，日志里写着 {No space left on device}。坐到终端前面，试着把它救回来。

@demo ops-disk

原理在[文件系统](#os-fs)那一站讲过：==删掉的只是名字，还有程序开着它，空间就不会还==。长远的办法是[日志轮转](#case-logger)，并且在用到 80% 的时候就告警。

## 权限：谁能对它做什么

每个文件都记着三组权限：主人、同组的人、其他人。每一组都是读 4、写 2、执行 1，加起来就是一个数字。

@demo ops-chmod

:::warn 看到 chmod 777 就要警惕
它的意思是==任何人都能改、都能执行==。权限不够的时候图省事改成 777，等于把门拆了。正确做法是弄清楚程序用哪个用户在跑，把文件的==主人==改对（{chown}）。
:::

## SSH：不用密码，怎么证明是我

@demo ops-ssh

把服务器的 SSH 收紧，常做这几件事：

- 关掉密码登录，只允许公钥（{PasswordAuthentication no}）
- 不允许直接用 root 登录（{PermitRootLogin no}），需要时用 {sudo}，==谁做的有记录==
- 只有跳板机暴露在公网，其他机器只允许从跳板机进来
- 人多了以后，换成==短期证书==，离职的人不用一台台去删公钥

## 写 Shell 脚本的底线

~~~bash 每个脚本都从这几行开始
#!/usr/bin/env bash
set -euo pipefail            # 出错就停；用到没定义的变量就停；管道里任何一段失败都算失败

tmp=$(mktemp -d)             # 临时文件放这里
trap 'rm -rf "$tmp"' EXIT    # 不管怎么退出，都清理干净

src="$1"                     # 变量两边都加双引号
cp "$src" "$tmp/data"
~~~

:::case 一个空变量，删光了用户的文件
2015 年 1 月，有人移动了 Steam 的安装目录，再启动时，==这个用户的所有文件都被删了==。脚本里有这样一行：

{rm -rf "$STEAMROOT/"*}

目录找不到，变量是空的，这一行就变成了 {rm -rf "/"*}。脚本作者甚至在上面留了一句注释：「吓人！」

==任何带变量的 rm，都先检查变量不为空==。写成 {"$\{STEAMROOT:?}"/*}，变量为空时会直接报错退出。提交之前再用 **ShellCheck** 扫一遍，它专门找这类问题。
:::
`.replace('$\\{', '${'),
    myths: [
      { s: 'uniq 会把整个文件里所有重复的行去掉。', v: false, w: '它只合并==相邻==的重复行。要去掉全部重复，先 {sort}，或者直接用 {sort -u}。' },
      { s: 'crontab 里写 0 0 13 * 5，表示「13 号并且是星期五」的零点执行。', v: false, w: '日和星期都写了，是==满足一个就执行==：每个 13 号，加上每个星期五。' },
      { s: '对一个目录有写和执行权限，就能删除里面别人的文件。', v: true, w: '删文件改的是==目录==，和文件自己的权限无关。所以 {/tmp} 要加上粘滞位，只许删自己的。' },
      { s: '服务写了 Restart=always，不管崩多少次，systemd 都会一直重启它。', v: false, w: '默认 10 秒内启动超过 5 次就==放弃==。一启动就崩的程序，配上默认的 0.1 秒间隔，不到两秒就用完了机会。' },
    ],
    qa: [
      { lv: 3, q: '怎么从访问日志里找出请求最多的 10 个 IP？', a: '{awk \'{print $1}\' access.log | sort | uniq -c | sort -rn | head -10}\n\n一步步解释：取第 1 列 → 排序，让相同的挨在一起 → 合并并计数 → 按数字倒序 → 取前 10 行。', f: [
        { q: '日志有 50 GB，这样做会不会把内存撑爆？', a: '{sort} 内存不够时会写临时文件，不会爆，但是很慢，还占磁盘。更好的写法是用 awk 边读边数：\n\n{awk \'{c[$1]++} END {for (k in c) print c[k], k}\' access.log | sort -rn | head}\n\n它只需要存==不重复的 IP==，不用给 50 GB 排序。再大就该用[分而治之](#case-bigdata)了。' },
        { q: '只看最近一小时的，怎么办？', a: '日志是按时间写的，先用 {tail} 或者按时间过滤缩小范围，再统计。例如 {grep \'31/Dec/2026:10:\' access.log | awk ...}。线上长期需要的，应该进日志系统，不要每次登录机器去翻。' },
      ] },
      { lv: 3, q: '磁盘满了，怎么排查？', a: '1. {df -h}：是哪个分区满了\n2. {df -i}：如果空间还有，看是不是 ==inode 用光了==\n3. {du -xh --max-depth=1 / | sort -rh | head}：一层层往下找大目录\n4. 如果 du 加起来比 df 少很多，用 {lsof +L1} 找==已经删除但还被打开==的文件\n\n先腾出空间恢复服务，再查是谁写的：没有轮转的日志、忘了清理的临时文件、旧的 Docker 镜像。', f: [
        { q: '日志文件正在被写，直接 rm 可以吗？', a: '名字没了，==空间不会还==，因为程序还开着它。应该清空而不是删除：{: > app.log}。已经误删的，找到进程号和文件描述符，执行 {: > /proc/进程号/fd/编号}，不用重启程序。' },
        { q: '空间明明够，为什么 root 能写，普通用户写不了？', a: 'ext4 默认给 root ==预留 5%==，防止磁盘写满后系统自己都动不了。普通用户看到的可用空间已经是 0 了，root 还有一点。大数据盘可以用 {tune2fs -m 1} 调小。' },
        { q: '几百万个小文件，rm * 报错怎么办？', a: '{Argument list too long}：Shell 把星号展开成几百万个名字，超过了一次能传的长度。用 {find 目录 -type f -delete}，它边找边删，不需要展开。' },
      ] },
      { lv: 3, q: '怎么让一个程序在服务器上一直运行？', a: '交给 **systemd**：开机自启、崩溃后重启、日志进 journalctl、能限制内存和文件数、能指定用哪个用户跑。\n\n{nohup 命令 &} 只解决「关掉终端不退出」，崩了没人管，机器重启也不会回来，==只适合临时跑一下==。容器环境里，这件事由 Kubernetes 来做。', f: [
        { q: '为什么关掉终端，程序会跟着退出？', a: '终端断开时，内核给会话的首领（Shell）发 **SIGHUP**，Shell 再转发给它启动的任务，这个信号的默认动作是结束。{nohup} 让程序忽略它；{tmux} 则是让会话留在服务器上，你只是离开了。更多见[信号](#os-ipc)。' },
        { q: '服务起不来，怎么查？', a: '{systemctl status} 看退出码和最后几行 → {journalctl -u 服务名 -n 100} 看完整日志 → 用服务里写的==同一个用户、同一条命令==手工跑一次。\n\n常见原因：路径写错、没有执行权限、端口被占用、环境变量没有带进来、改了服务文件忘记 {daemon-reload}。' },
      ] },
      { lv: 2, q: '脚本手动执行没问题，放到 crontab 里就不行，为什么？', a: '因为==环境不一样==：\n- {PATH} 很短，找不到命令，要写完整路径\n- 不会读 {.bashrc}，自己设的变量都没有\n- 当前目录是家目录，相对路径会错\n- 默认用 {/bin/sh}，不是 bash\n- 命令里的 {%} 要转义\n\n排查办法：把输出存下来，{>> /var/log/job.log 2>&1}，看它到底报了什么。', f: [
        { q: '怎么防止上一次没跑完，下一次又启动？', a: '用文件锁：{flock -n /tmp/job.lock 命令}。拿不到锁就直接退出，进程结束时==锁由内核自动释放==，不会像「建一个标记文件」那样，崩了以后标记留在那里，再也跑不起来。' },
        { q: '三台机器都部署了，怎么保证只有一台执行？', a: '小规模：只在一台上配。更稳的是抢[分布式锁](#distributed)，或者用统一的调度系统，比如 Kubernetes 的 CronJob、XXL-JOB。不管哪种，==任务本身都要写成幂等的==，因为偶尔跑两次是避免不了的。' },
      ] },
      { lv: 2, q: '文件权限 755、644、600 分别是什么意思？', a: '三个数字依次是主人、同组的人、其他人；读 4，写 2，执行 1。\n- **755**：主人什么都行，别人只能读和执行。用在程序、目录上\n- **644**：主人能改，别人只读。用在普通文件上\n- **600**：==只有主人能碰==。用在私钥、密码文件上', f: [
        { q: '目录的 x 权限是什么意思？', a: '能不能==进去==，以及能不能打开里面的文件。只有 r 没有 x，能看到文件名，但是一个都打不开；只有 x 没有 r，列不出来，但是知道名字就能打开。' },
        { q: '为什么我能删掉 root 建的文件？', a: '因为删除文件改的是==目录==，不是文件。只要你对这个目录有写和执行权限，就能删里面的任何文件。{/tmp} 加了粘滞位（1777），只有文件的主人能删自己的。' },
      ] },
      { lv: 2, q: 'SSH 公钥登录是怎么证明身份的？', a: '服务器上存着你的公钥，你的电脑上有对应的私钥。登录时，客户端用私钥对==这次连接独有的会话编号==签名，服务器用公钥验证签名。\n\n整个过程私钥没有离开电脑，签名也只对这一次连接有效，==被人截获了也没有用==。', f: [
        { q: '第一次连接时，提示确认指纹是什么意思？', a: '反过来的问题：==服务器怎么证明它是真的==。第一次见面没法自动判断，所以把它的公钥指纹给你看，确认后记在 {known_hosts} 里。以后指纹变了就会警告：可能重装过系统，也可能有人在中间冒充。' },
        { q: '经过跳板机登录，要把私钥放到跳板机上吗？', a: '==千万不要==。用 {ssh -J 跳板机 内网机器}：跳板机只负责转发加密后的数据，看不到内容，私钥一直在自己电脑上。也不要随便开代理转发（{-A}），跳板机的管理员能借用你的钥匙去登录别处。' },
      ] },
      { lv: 2, q: 'set -euo pipefail 是什么意思？加上就万无一失了吗？', a: '- {-e}：有命令失败就退出\n- {-u}：用到没定义的变量就报错\n- {pipefail}：管道里==任何一段==失败，整条都算失败\n\n不是万无一失。写在 {if}、{&&}、{||} 里的命令失败了不会退出；函数在这些位置被调用时，==里面的 -e 也会失效==；{grep} 没找到东西也算「失败」，会让脚本意外停下。', f: [
        { q: '那 grep 没找到，不想让脚本退出，怎么写？', a: '写成 {count=$(grep -c ERROR app.log || true)}，明确表示「没找到也没关系」。不要为了这一处把整个 {set -e} 去掉。' },
      ] },
      { lv: 1, q: '要在 200 台机器上执行同一条命令，怎么做？', a: '用 Ansible 之类的工具，不要自己写 for 循环。原因：能并行、能汇总哪些成功哪些失败、断了能继续。\n\n更重要的是==步骤==：先在 1 台上试 → 再 5 台 → 再分批，每批之间检查监控。命令要能重复执行，并且提前想好怎么撤回。', f: [
        { q: '为什么不能一次全部执行？', a: '命令写错了，==200 台一起坏==。很多大事故就是「把一条没问题的命令，同时推到了所有机器上」。分批的意义不是慢，是出错时还剩下大部分是好的。见[发布与回滚](#ops-release)。' },
      ] },
    ],
    refs: [
      ['crontab(5) 手册', 'https://man7.org/linux/man-pages/man5/crontab.5.html'],
      ['systemd.service(5) 手册', 'https://man7.org/linux/man-pages/man5/systemd.service.5.html'],
      ['systemd.unit(5)：启动次数限制', 'https://man7.org/linux/man-pages/man5/systemd.unit.5.html'],
      ['systemd 源码：限制是怎么数的', 'https://github.com/systemd/systemd/blob/main/src/basic/ratelimit.c'],
      ['systemd.timer(5) 手册', 'https://man7.org/linux/man-pages/man5/systemd.timer.5.html'],
      ['flock(1) 手册', 'https://man7.org/linux/man-pages/man1/flock.1.html'],
      ['uniq(1) 手册', 'https://man7.org/linux/man-pages/man1/uniq.1.html'],
      ['lsof(8) 手册', 'https://man7.org/linux/man-pages/man8/lsof.8.html'],
      ['path_resolution(7)：权限位怎么判断', 'https://man7.org/linux/man-pages/man7/path_resolution.7.html'],
      ['RFC 4252：SSH 的公钥认证', 'https://www.rfc-editor.org/rfc/rfc4252'],
      ['ssh(1) 手册', 'https://man7.org/linux/man-pages/man1/ssh.1.html'],
      ['bash(1) 手册：set 的各个选项', 'https://man7.org/linux/man-pages/man1/bash.1.html'],
      ['Steam 误删用户文件的问题报告', 'https://github.com/ValveSoftware/steam-for-linux/issues/3671'],
      ['ShellCheck', 'https://www.shellcheck.net/'],
    ],
  });

  /* ---------- 迷你 Shell：只认识十来个命令，不用 eval ---------- */
  const LOG = `10.0.0.5 01 GET /api/cart 200 512 0.023
10.0.0.8 03 GET /api/items 200 2048 0.041
10.0.3.77 05 GET /health 200 2 0.001
10.0.0.5 09 POST /api/pay 502 157 3.004
172.16.0.9 14 GET /wp-login.php 404 153 0.002
10.0.0.5 21 POST /api/pay 502 157 3.001
192.168.1.20 27 GET /api/items 200 2048 0.038
10.0.3.77 35 GET /health 200 2 0.001
172.16.0.9 44 GET /admin.php 404 153 0.002
10.0.0.8 52 GET /api/cart 200 498 0.019
10.0.0.5 63 GET /api/items 304 0 0.012
172.16.0.9 65 GET /.env 404 153 0.002
10.0.3.77 65 GET /health 200 2 0.001
192.168.1.20 71 POST /api/pay 200 96 0.312
10.0.0.8 78 GET /api/items 200 2048 0.044
10.0.0.5 83 POST /api/pay 504 160 5.001
10.0.3.77 95 GET /health 200 2 0.001
172.16.0.9 97 GET /backup.zip 404 153 0.002
10.0.0.5 104 GET /api/cart 200 512 0.022
192.168.1.20 110 GET /api/cart 200 498 0.020
10.0.0.5 121 POST /api/pay 200 96 0.287
10.0.0.8 124 GET /api/items 500 87 0.105
10.0.3.77 125 GET /health 200 2 0.001
10.0.0.5 133 GET /api/items 200 2048 0.040
192.168.1.20 141 GET /favicon.ico 404 153 0.002
10.0.0.8 150 GET /api/cart 200 505 0.021`.split('\n').map(l => { const [ip, t, m, p, st, b, s] = l.split(' '), T = +t; return ip + ' - - [31/Dec/2026:10:0' + Math.floor(T / 60) + ':' + String(T % 60).padStart(2, '0') + ' +0800] "' + m + ' ' + p + ' HTTP/1.1" ' + st + ' ' + b + ' ' + s; });
  const sh = (() => {
    const bad = m => { throw new Error(m); };
    const lex = src => {
      const out = [{ a: [], s: 0 }]; let cur = null, i = 0; const top = () => out[out.length - 1], push = () => { if (cur != null) { top().a.push(cur); cur = null; } };
      while (i < src.length) {
        const c = src[i];
        if (c === "'") { const j = src.indexOf("'", i + 1); if (j < 0) bad('单引号没有配对'); cur = (cur || '') + src.slice(i + 1, j); i = j + 1; }
        else if (c === '"') { let t = ''; i++; while (src[i] !== '"') { if (i >= src.length) bad('双引号没有配对'); if (src[i] === '\\' && /["\\$]/.test(src[i + 1] || '')) i++; t += src[i++]; } cur = (cur || '') + t; i++; }
        else if (c === '\\') { cur = (cur || '') + (src[i + 1] || ''); i += 2; }
        else if (c === '|') { push(); top().e = i; if (!top().a.length || src[i + 1] === '|') bad('竖线前后都要有命令'); out.push({ a: [], s: i + 1 }); i++; }
        else if (/[;&><]/.test(c)) bad('这里只支持用竖线连起来的命令，不支持 ' + c);
        else if (/\s/.test(c)) { push(); i++; } else { cur = (cur || '') + c; i++; }
      }
      push(); top().e = src.length; if (!top().a.length) bad(out.length > 1 ? '竖线后面还缺一个命令' : '敲一条命令试试'); return out.map(x => ({ a: x.a, t: src.slice(x.s, x.e).trim() }));
    };
    const KL = { digit: '0-9', alpha: 'A-Za-z', alnum: 'A-Za-z0-9', space: ' \\t', upper: 'A-Z', lower: 'a-z', punct: '!-\\/:-@\\[-`{-~' };
    const re = (src, ere, fl) => {
      let o = ''; for (let i = 0; i < src.length; i++) {
        const c = src[i], n = src[i + 1];
        if (c === '[') { let j = i + 1; if (src[j] === '^') j++; if (src[j] === ']') j++; while (j < src.length && src[j] !== ']') { if (src[j] === '[' && src[j + 1] === ':') { j = src.indexOf(':]', j); if (j < 0) bad('方括号没有配对'); j++; } j++; } if (j >= src.length) bad('方括号没有配对'); let b = src.slice(i + 1, j); const neg = b[0] === '^'; if (neg) b = b.slice(1); b = b.replace(/\[:(\w+):\]|([\\\]])/g, (m, k, x) => (k ? KL[k] || bad('不认识的字符类 ' + k) : '\\' + x)); o += '[' + (neg ? '^' : '') + b + ']'; i = j; }
        else if (c === '\\') { o += n == null ? bad('反斜杠后面缺一个字符') : !ere && /[(){}|+?]/.test(n) ? n : /[<>]/.test(n) ? '\\b' : /[wWsSbB0-9]/.test(n) ? '\\' + n : n === 't' ? '\\t' : /[a-zA-Z]/.test(n) ? n : '\\' + n; i++; }
        else if (!ere && /[(){}|+?]/.test(c)) o += '\\' + c; else if (!ere && c === '*' && (!o || o === '^')) o += '\\*'; else o += c;
      } try { return new RegExp(o, fl || ''); } catch (e) { return bad('正则写错了：' + src); }
    };
    // 数字按 awk 的习惯输出：整数原样，小数保留 6 位有效数字
    const g = (x, p) => { if (!isFinite(x)) return isNaN(x) ? 'nan' : x < 0 ? '-inf' : 'inf'; if (!x) return '0'; const e = Math.floor(Math.log10(Math.abs(Number(x.toPrecision(p))))); if (e < -4 || e >= p) { let [m, k] = x.toExponential(p - 1).split('e'); if (m.includes('.')) m = m.replace(/\.?0+$/, ''); return m + 'e' + (k[0] === '-' ? '-' : '+') + k.replace(/[-+]/, '').padStart(2, '0'); } const s = x.toFixed(Math.max(0, p - 1 - e)); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
    const NUM = /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/, fv = s => (NUM.test(s) ? { s, n: parseFloat(s) } : s), isN = v => v === undefined || typeof v !== 'string', num = v => (typeof v === 'number' ? v : v === undefined ? 0 : typeof v === 'object' ? v.n : parseFloat((/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(v) || ['0'])[0])), str = v => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : g(v, 6)) : v === undefined ? '' : typeof v === 'object' ? v.s : v), yes = v => (typeof v === 'string' ? v !== '' : v === undefined ? false : typeof v === 'object' ? v.n !== 0 : v !== 0), cmp = (a, b) => { if (isN(a) && isN(b)) return num(a) - num(b); a = str(a); b = str(b); return a < b ? -1 : a > b ? 1 : 0; };
    const fmt = (f, a) => { let i = 0; return f.replace(/%([-0 +]*)(\d*)(?:\.(\d+))?([a-zA-Z%])/g, (m, fl, w, p, t) => { if (t === '%') return '%'; const v = a[i++]; let s; if (t === 'd' || t === 'i') s = String(Math.trunc(num(v))); else if (t === 'f') s = num(v).toFixed(p == null ? 6 : +p); else if (t === 'e') s = num(v).toExponential(p == null ? 6 : +p).replace(/e([-+])(\d)$/, 'e$10$2'); else if (t === 'g') s = g(num(v), p == null ? 6 : +p || 1); else if (t === 'x') s = Math.trunc(num(v)).toString(16); else if (t === 'c') s = isN(v) ? String.fromCharCode(num(v)) : str(v).slice(0, 1); else if (t === 's') { s = str(v); if (p != null) s = s.slice(0, +p); } else bad('printf 不支持 %' + t); if (/[-]/.test(fl)) return s.padEnd(+w); if (/0/.test(fl) && t !== 's') return s[0] === '-' ? '-' + s.slice(1).padStart(+w - 1, '0') : s.padStart(+w, '0'); return s.padStart(+w); }); };
    const esc = s => s.replace(/\\(["\\/nt])/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
    const awkC = src => {
      const T = []; let i = 0; const opd = () => { const l = T[T.length - 1]; return l && (/^(num|str|name)$/.test(l.t) || /^(\)|\]|\+\+|--)$/.test(l.v)); };
      while (i < src.length) {
        const c = src[i], r = src.slice(i); let m;
        if (c === '\n') { T.push({ t: 'p', v: ';' }); i++; } else if (/\s/.test(c)) i++; else if (c === '#') { while (i < src.length && src[i] !== '\n') i++; }
        else if ((m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(r))) { T.push({ t: 'num', v: parseFloat(m[0]) }); i += m[0].length; }
        else if (c === '"') { m = /^"((?:[^"\\]|\\.)*)"/.exec(r) || bad('awk 里的双引号没有配对'); T.push({ t: 'str', v: esc(m[1]) }); i += m[0].length; }
        else if (c === '/' && !opd()) { m = /^\/((?:[^/\\\[]|\\.|\[(?:[^\]\\]|\\.)*\])*)\//.exec(r) || bad('awk 里的正则没有写完'); T.push({ t: 'ere', v: re(m[1].replace(/\\\//g, '/'), true) }); i += m[0].length; }
        else if ((m = /^[A-Za-z_]\w*/.exec(r))) { T.push({ t: /^(BEGIN|END|print|printf|if|else|for|in|next|delete|while|exit)$/.test(m[0]) ? 'kw' : 'name', v: m[0] }); i += m[0].length; }
        else { m = /^(\|\||&&|!~|[-+*/%<>=!]=|\+\+|--|[-+*/%^<>=!~?:;,(){}\[\]$])/.exec(r) || bad('awk 看不懂这里：' + r.slice(0, 8)); T.push({ t: 'p', v: m[0] }); i += m[0].length; }
      }
      let p = 0; const pk = v => T[p] && T[p].t !== 'str' && T[p].v === v, eat = v => (pk(v) ? (p++, true) : false), need = v => eat(v) || bad('awk 程序里少了 ' + v + (T[p] ? '' : '，写到最后没有收尾')), isop = () => T[p] && (/^(num|str|ere|name)$/.test(T[p].t) || (T[p].t === 'p' && /^(\$|!|\(|\+\+|--|-|\+)$/.test(T[p].v)));
      const lv = (get, set) => { const f = c => get(c); f.set = set; return f; }, bin = (sub, ops) => () => { let a = sub(); for (;;) { const o = Object.keys(ops).find(k => pk(k)); if (!o) return a; p++; const l = a, r = sub(), f = ops[o]; a = c => f(num(l(c)), num(r(c))); } };
      let noGt = 0, noIn = 0;
      const field = e => lv(c => { const n = Math.trunc(num(e(c))); return n < 0 ? bad('awk 的列号不能是负数') : c.get(n); }, (c, v) => c.setF(Math.trunc(num(e(c))), str(v)));
      const args = end => { const L = []; if (!pk(end)) do L.push(expr()); while (eat(',')); need(end); return L; };
      const FN = { length: (c, a) => (a.length ? str(a[0](c)) : c.get0()).length, substr: (c, a) => { const s = str(a[0](c)), m = Math.round(num(a[1](c))), n = a[2] ? Math.round(num(a[2](c))) : Infinity, st = Math.max(1, m), en = Math.min(s.length + 1, m + n); return en > st ? s.slice(st - 1, en - 1) : ''; }, index: (c, a) => str(a[0](c)).indexOf(str(a[1](c))) + 1, int: (c, a) => Math.trunc(num(a[0](c))), toupper: (c, a) => str(a[0](c)).toUpperCase(), tolower: (c, a) => str(a[0](c)).toLowerCase(), sprintf: (c, a) => fmt(str(a[0](c)), a.slice(1).map(x => x(c))), split: (c, a) => { const s = str(a[0](c)), A = (c.v[a[1].nm] = Object.create(null)), L = cutF(s, a[2] ? (a[2].re || str(a[2](c))) : c.FS); L.forEach((x, k) => { A[k + 1] = fv(x); }); return L.length; }, sub: (c, a) => rep(c, a, ''), gsub: (c, a) => rep(c, a, 'g') };
      const rep = (c, a, fl) => { const R = a[0].re ? new RegExp(a[0].re.source, fl) : re(str(a[0](c)), true, fl), to = str(a[1](c)), tg = a[2] || field(() => 0), s = str(tg(c)); let n = 0; const o = s.replace(R, m => { n++; return to.replace(/\\&|&/g, k => (k === '&' ? m : '&')); }); if (n) tg.set(c, o); return n; };
      const prim = () => {
        const t = T[p++] || bad('awk 程序写到一半就没了');
        if (t.t === 'num' || t.t === 'str') return () => t.v; if (t.t === 'ere') { const f = c => (t.v.test(c.get0()) ? 1 : 0); f.re = t.v; return f; }
        if (t.v === '(') { const a = noGt, b = noIn; noGt = noIn = 0; const e = expr(); noGt = a; noIn = b; need(')'); return c => e(c); }
        if (t.v === '$') { const e = pk('++') || pk('--') ? unary() : prim(); return field(e); }
        if (t.t === 'name') { const n = t.v; if (FN[n]) { const a = eat('(') ? args(')') : []; return c => FN[n](c, a); } if (eat('(')) bad('这里没有 awk 函数 ' + n); if (eat('[')) { const k = args(']'), key = c => k.map(x => str(x(c))).join('\x1c'); const f = lv(c => { const A = c.v[n] || (c.v[n] = Object.create(null)), z = key(c); return z in A ? A[z] : (A[z] = undefined); }, (c, v) => { (c.v[n] || (c.v[n] = Object.create(null)))[key(c)] = v; }); f.del = c => { if (c.v[n]) delete c.v[n][key(c)]; }; return f; } const f = lv(c => (n === 'NR' || n === 'FNR' ? c.NR : n === 'NF' ? c.nf() : n === 'FS' ? c.FS : n === 'OFS' ? c.OFS : c.v[n]), (c, v) => { if (n === 'FS' || n === 'OFS') c[n] = str(v); else c.v[n] = v; }); f.nm = n; return f; }
        return bad('awk 看不懂这里：' + t.v);
      };
      const post = () => { const a = prim(); if (a.set && (pk('++') || pk('--'))) { const d = T[p++].v === '++' ? 1 : -1; return c => { const x = num(a(c)); a.set(c, x + d); return x; }; } return a; };
      const pow = () => { const a = post(); if (eat('^')) { const b = unary(); return c => Math.pow(num(a(c)), num(b(c))); } return a; };
      function unary() { if (pk('++') || pk('--')) { const d = T[p++].v === '++' ? 1 : -1, a = prim(); if (!a.set) bad('++ 后面要跟变量'); return c => { const x = num(a(c)) + d; a.set(c, x); return x; }; } if (eat('!')) { const a = unary(); return c => (yes(a(c)) ? 0 : 1); } if (eat('-')) { const a = unary(); return c => -num(a(c)); } if (eat('+')) { const a = unary(); return c => num(a(c)); } return pow(); }
      const mul = bin(unary, { '*': (a, b) => a * b, '/': (a, b) => (b === 0 ? bad('awk 里除以了 0') : a / b), '%': (a, b) => (b === 0 ? bad('awk 里除以了 0') : a % b) }), add = bin(mul, { '+': (a, b) => a + b, '-': (a, b) => a - b });
      const cat = () => { let a = add(); while (isop() && !pk('-') && !pk('+')) { const l = a, r = add(); a = c => str(l(c)) + str(r(c)); } return a; };
      const CM = { '<': d => d < 0, '<=': d => d <= 0, '==': d => d === 0, '!=': d => d !== 0, '>': d => d > 0, '>=': d => d >= 0 };
      const rel = () => { const a = cat(), o = Object.keys(CM).find(k => pk(k) && !(k === '>' && noGt)); if (!o) return a; p++; const b = cat(), f = CM[o]; return c => (f(cmp(a(c), b(c))) ? 1 : 0); };
      const mat = () => { let a = rel(); while (pk('~') || pk('!~')) { const neg = T[p++].v === '!~', l = a, r = rel(); a = c => ((r.re ? r.re : re(str(r(c)), true)).test(str(l(c))) !== neg ? 1 : 0); } return a; };
      const inn = () => { let a = mat(); while (!noIn && eat('in')) { const l = a, n = T[p++].v; a = c => (c.v[n] && str(l(c)) in c.v[n] ? 1 : 0); } return a; };
      const and = () => { let a = inn(); while (eat('&&')) { const l = a, r = inn(); a = c => (yes(l(c)) && yes(r(c)) ? 1 : 0); } return a; }, or = () => { let a = and(); while (eat('||')) { const l = a, r = and(); a = c => (yes(l(c)) || yes(r(c)) ? 1 : 0); } return a; };
      function expr() { const a = or(); if (eat('?')) { const x = expr(); need(':'); const y = expr(); return c => (yes(a(c)) ? x(c) : y(c)); } const o = ['=', '+=', '-=', '*=', '/=', '%='].find(k => pk(k)); if (o) { if (!a.set) bad('等号左边要是变量或者某一列'); p++; const b = expr(); return c => { let v = b(c); if (o !== '=') { const x = num(a(c)), y = num(v); v = o === '+=' ? x + y : o === '-=' ? x - y : o === '*=' ? x * y : y === 0 ? bad('awk 里除以了 0') : o === '/=' ? x / y : x % y; } a.set(c, v); return v; }; } return a; }
      const block = () => { need('{'); const L = []; while (!pk('}')) { if (!T[p]) bad('awk 程序里少了 }'); if (eat(';')) continue; L.push(stmt()); } p++; return c => { for (const s of L) s(c); }; };
      function stmt() {
        if (pk('{')) return block();
        if (eat('print') || pk('printf')) { const f = pk('printf') && T[p].t === 'kw' ? (p++, true) : false; const paren = pk('('), L = []; noGt = 1; if (T[p] && !pk(';') && !pk('}')) { if (paren) { const save = p; p++; const a = noGt; noGt = 0; const M = args(')'); noGt = a; if (!T[p] || pk(';') || pk('}')) L.push(...M); else p = save; } if (!L.length) do L.push(expr()); while (eat(',')); } noGt = 0; if (pk('>')) bad('这里不支持写到文件'); if (f) return c => { c.out(fmt(str(L[0](c)), L.slice(1).map(x => x(c))), true); }; return c => c.out(L.length ? L.map(x => str(x(c))).join(c.OFS) : c.get0()); }
        if (eat('if')) { need('('); const e = expr(); need(')'); while (eat(';')); const a = stmt(); const s = p; while (eat(';')); let b = null; if (eat('else')) { while (eat(';')); b = stmt(); } else p = s; return c => { if (yes(e(c))) a(c); else if (b) b(c); }; }
        if (eat('while')) { need('('); const e = expr(); need(')'); const b = stmt(); return c => { let n = 0; while (yes(e(c))) { b(c); if (++n > 1e5) bad('循环停不下来'); } }; }
        if (eat('for')) { need('('); if (T[p] && T[p].t === 'name' && T[p + 1] && T[p + 1].v === 'in') { const k = T[p].v, n = T[p + 2].v; p += 3; need(')'); const b = stmt(); return c => { Object.keys(c.v[n] || {}).forEach(x => { c.v[k] = fv(x); b(c); }); }; } const a = pk(';') ? null : expr(); need(';'); const e = pk(';') ? null : expr(); need(';'); const z = pk(')') ? null : expr(); need(')'); const b = stmt(); return c => { let n = 0; for (a && a(c); !e || yes(e(c)); z && z(c)) { b(c); if (++n > 1e5) bad('循环停不下来'); } }; }
        if (eat('next')) return () => { throw NEXT; }; if (eat('exit')) return () => { throw EXIT; }; if (eat('delete')) { const a = prim(); if (!a.del) bad('delete 后面要跟数组里的一项'); return c => a.del(c); } const e = expr(); return c => { e(c); };
      }
      const R = []; while (T[p]) { if (eat(';')) continue; let pat = null; if (!pk('{')) pat = eat('BEGIN') ? 'B' : eat('END') ? 'E' : expr(); const act = pk('{') ? block() : null; if (!act && typeof pat === 'string') bad(pat === 'B' ? 'BEGIN 后面要跟大括号' : 'END 后面要跟大括号'); R.push([pat, act || (c => c.out(c.get0()))]); } if (!R.length) bad('awk 后面要写程序，比如 \'{print $1}\''); return R;
    };
    const NEXT = { n: 1 }, EXIT = { x: 1 }, cutF = (s, FS) => { if (FS === ' ') { const t = s.replace(/^[ \t\n]+|[ \t\n]+$/g, ''); return t ? t.split(/[ \t\n]+/) : []; } if (s === '') return []; return s.split(FS instanceof RegExp ? new RegExp(FS.source) : FS.length === 1 ? FS : re(FS, true)); };
    const awk = (a, inp) => {
      let FS = ' ', prog = null; const v = Object.create(null), files = []; for (let i = 0; i < a.length; i++) { if (/^-F/.test(a[i])) { FS = a[i].length > 2 ? a[i].slice(2) : a[++i]; if (FS === '\\t' || FS === 't') FS = '\t'; } else if (a[i] === '-v') { const [k, ...r] = (a[++i] || '').split('='); v[k] = fv(r.join('=')); } else if (prog == null) prog = a[i]; else files.push(a[i]); } if (prog == null) bad('awk 后面要写程序，比如 \'{print $1}\'');
      const R = awkC(prog), L = inp(files); let buf = '', rec = '', F = null, stale = false; const c = { v, FS, OFS: ' ', NR: 0, out(s, raw) { buf += raw ? s : s + '\n'; if (buf.length > 2e5) bad('输出太多了'); }, sp() { if (!F) F = cutF(rec, c.FS); return F; }, get0() { if (stale) { rec = F.join(c.OFS); stale = false; } return rec; }, get(n) { return n === 0 ? fv(c.get0()) : fv(c.sp()[n - 1] == null ? '' : c.sp()[n - 1]) === '' && c.sp()[n - 1] == null ? undefined : fv(c.sp()[n - 1]); }, setF(n, s) { if (n === 0) { rec = s; F = null; stale = false; } else { c.sp(); while (F.length < n) F.push(''); F[n - 1] = s; stale = true; } }, nf: () => c.sp().length };
      const run = (k, one) => { for (const [p, f] of R) if (p === k) f(c); };
      try { run('B'); if (R.some(r => r[0] !== 'B')) for (const l of L) { rec = l; F = null; stale = false; c.NR++; try { for (const [p, f] of R) if (typeof p !== 'string' && (p === null || yes(p(c)))) f(c); } catch (e) { if (e !== NEXT) throw e; } } run('E'); } catch (e) { if (e !== EXIT) throw e; } if (buf === '') return []; if (buf.endsWith('\n')) buf = buf.slice(0, -1); return buf.split('\n');
    };
    const opts = (a, val) => { const o = {}, r = []; for (let i = 0; i < a.length; i++) { const x = a[i]; if (x === '--') { r.push(...a.slice(i + 1)); break; } if (/^-\d+$/.test(x)) o.n = x.slice(1); else if (/^-[a-zA-Z]/.test(x)) { for (let j = 1; j < x.length; j++) { const k = x[j]; if (val.includes(k)) { const w = j + 1 < x.length ? x.slice(j + 1) : a[++i]; if (w == null) bad('参数 -' + k + ' 后面少了东西'); (o[k] = o[k] || []).push(w); break; } o[k] = true; } } else r.push(x); } return [o, r]; };
    const only = (o, ok, c) => Object.keys(o).forEach(k => { if (!ok.includes(k)) bad(c + ' 的 -' + k + ' 这里不支持'); });
    const list = s => s.split(',').map(x => { const m = /^(\d*)-(\d*)$/.exec(x) || (/^\d+$/.test(x) ? [0, x, x] : bad('列号写错了：' + x)); return [+m[1] || 1, m[2] === '' ? 1e9 : +m[2]]; }), inL = (L, n) => L.some(([a, b]) => n >= a && n <= b);
    const sset = s => { let o = ''; for (let i = 0; i < s.length; i++) { const m = /^\[:(\w+):\]/.exec(s.slice(i)); if (m) { const r = new RegExp('[' + KL[m[1]] + ']'); for (let c = 0; c < 128; c++) if (r.test(String.fromCharCode(c))) o += String.fromCharCode(c); i += m[0].length - 1; } else if (s[i] === '\\') { i++; o += s[i] === 'n' ? '\n' : s[i] === 't' ? '\t' : s[i]; } else if (s[i + 1] === '-' && s[i + 2]) { for (let c = s.charCodeAt(i); c <= s.charCodeAt(i + 2); c++) o += String.fromCharCode(c); i += 2; } else o += s[i]; } return o; };
    const cn = s => parseFloat((/^\s*-?(\d+\.?\d*|\.\d+)/.exec(s) || ['0'])[0]);
    const CMD = {
      cat: (a, inp) => { const [o, f] = opts(a, ''); only(o, 'n', 'cat'); return inp(f).map((l, i) => (o.n ? String(i + 1).padStart(6) + '\t' + l : l)); },
      grep: (a, inp) => { const [o, r] = opts(a, 'emABC'); only(o, 'viceEonwxmFeh', 'grep'); const pt = o.e ? o.e[0] : r.shift(); if (pt == null) bad('grep 后面要写找什么'); const mk = fl => { const s = o.F ? pt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : re(pt, !!o.E).source; return new RegExp(o.x ? '^(?:' + s + ')$' : o.w ? '(?<!\\w)(?:' + s + ')(?!\\w)' : s, fl + (o.i ? 'i' : '')); }, R = mk(''), G = mk('g'); let L = inp(r).map((l, i) => [i + 1, l]).filter(([, l]) => R.test(l) !== !!o.v); if (o.m) L = L.slice(0, +o.m[0]); if (o.c) return [String(L.length)]; if (o.o) return o.v ? [] : L.flatMap(([n, l]) => (l.match(G) || []).filter(Boolean).map(m => (o.n ? n + ':' : '') + m)); return L.map(([n, l]) => (o.n ? n + ':' : '') + l); },
      awk,
      cut: (a, inp) => { const [o, f] = opts(a, 'dfc'); only(o, 'dfcs', 'cut'); if (o.c) { const L = list(o.c[0]); return inp(f).map(l => [...l].filter((x, i) => inL(L, i + 1)).join('')); } if (!o.f) bad('cut 要用 -f 说明取第几段'); const L = list(o.f[0]), d = o.d ? o.d[0] : '\t'; if (d.length !== 1) bad('cut 的分隔符只能是一个字符'); return inp(f).flatMap(l => { if (!l.includes(d)) return o.s ? [] : [l]; return [l.split(d).filter((x, i) => inL(L, i + 1)).join(d)]; }); },
      sort: (a, inp) => {
        const [o, f] = opts(a, 'kt'); only(o, 'nrukt', 'sort'); const K = (o.k || []).map(s => { const m = /^(\d+)([nr]*)(?:,(\d+)([nr]*))?$/.exec(s) || bad('sort -k 写错了：' + s), fl = m[2] + (m[4] || ''); return { a: +m[1], b: m[3] ? +m[3] : 1e9, n: fl ? fl.includes('n') : !!o.n, r: fl ? fl.includes('r') : !!o.r }; }), t = o.t && o.t[0];
        const flds = l => { if (t) return l.split(t); return l.match(/[ \t]*[^ \t]+|[ \t]+$/g) || []; }, key = (l, k) => flds(l).slice(k.a - 1, k.b).join(t || ''), c1 = (x, y, n) => (n ? cn(x) - cn(y) : x < y ? -1 : x > y ? 1 : 0); if (!K.length) K.push({ all: 1, n: !!o.n, r: !!o.r });
        const kc = (x, y) => { for (const k of K) { const d = k.all ? c1(x, y, k.n) : c1(key(x, k), key(y, k), k.n); if (d) return k.r ? -d : d; } return 0; }; let L = inp(f).slice().sort((x, y) => kc(x, y) || (o.u ? 0 : (x < y ? -1 : x > y ? 1 : 0) * (o.r ? -1 : 1))); if (o.u) L = L.filter((x, i) => !i || kc(L[i - 1], x) !== 0); return L;
      },
      uniq: (a, inp) => { const [o, f] = opts(a, ''); only(o, 'cdui', 'uniq'); const G = []; inp(f).forEach(l => { const g0 = G[G.length - 1]; if (g0 && (o.i ? g0[0].toLowerCase() === l.toLowerCase() : g0[0] === l)) g0[1]++; else G.push([l, 1]); }); return G.filter(([, n]) => (!o.d || n > 1) && (!o.u || n === 1)).map(([l, n]) => (o.c ? String(n).padStart(7) + ' ' + l : l)); },
      head: (a, inp) => { const [o, f] = opts(a, 'n'); only(o, 'n', 'head'); const n = +(Array.isArray(o.n) ? o.n[0] : o.n || 10); if (!(n >= 0)) bad('head 的行数写错了'); return inp(f).slice(0, n); },
      tail: (a, inp) => { const [o, f] = opts(a, 'n'); if (o.f) bad('tail -f 会一直等新的内容，这里没有新的了'); only(o, 'n', 'tail'); const s = String(Array.isArray(o.n) ? o.n[0] : o.n || 10), L = inp(f); if (!/^\+?\d+$/.test(s)) bad('tail 的行数写错了'); return s[0] === '+' ? L.slice(Math.max(0, +s.slice(1) - 1)) : +s ? L.slice(-s) : []; },
      wc: (a, inp) => { const [o, f] = opts(a, ''); only(o, 'lwc', 'wc'); const L = inp(f), all = !o.l && !o.w && !o.c, r = []; if (o.l || all) r.push(L.length); if (o.w || all) r.push(L.reduce((n, l) => n + (l.match(/\S+/g) || []).length, 0)); if (o.c || all) r.push(L.reduce((n, l) => n + l.length + 1, 0)); const wd = r.length < 2 ? 1 : f.length ? String(Math.max(...r)).length : 7; return [r.map(x => String(x).padStart(wd)).join(' ') + (f.length ? ' ' + f[0] : '')]; },
      tr: (a, inp) => { const [o, r] = opts(a, ''); only(o, 'ds', 'tr'); const A = sset(r[0] == null ? bad('tr 后面要写换什么') : r[0]), B = r[1] == null ? null : sset(r[1]); let s = inp([]).map(l => l + '\n').join(''); if (o.d) s = [...s].filter(c => !A.includes(c)).join(''); else if (B != null) s = [...s].map(c => { const i = A.lastIndexOf(c); return i < 0 ? c : B[Math.min(i, B.length - 1)]; }).join(''); else if (!o.s) bad('tr 要写两组字符，或者用 -d 删除'); if (o.s) { const S = B || A; s = [...s].filter((c, i, L) => !(i && L[i - 1] === c && S.includes(c))).join(''); } if (s === '') return []; return (s.endsWith('\n') ? s.slice(0, -1) : s).split('\n'); },
      sed: (a, inp) => {
        const [o, r] = opts(a, 'e'); only(o, 'nEre', 'sed'); const src = o.e ? o.e.join(';') : r.shift(); if (src == null) bad('sed 后面要写做什么'); const E = !!(o.E || o.r), C = []; let i = 0; const ws = () => { while (/[\s;]/.test(src[i] || '')) i++; }, till = d => { let t = ''; while (i < src.length && src[i] !== d) { if (src[i] === '\\' && src[i + 1] === d) { t += d; i += 2; } else if (src[i] === '\\') { t += src[i] + (src[i + 1] || ''); i += 2; } else t += src[i++]; } if (src[i] !== d) bad('sed 命令没有写完整'); i++; return t; }, adr = () => { const m = /^\d+/.exec(src.slice(i)); if (m) { i += m[0].length; return +m[0]; } if (src[i] === '$') { i++; return '$'; } if (src[i] === '/') { i++; return re(till('/'), E); } return null; };
        for (ws(); i < src.length; ws()) { const x = { a: adr() }; if (x.a != null && src[i] === ',') { i++; x.b = adr(); if (x.b == null) bad('sed 的行号范围没写完'); } if (src[i] === '!') { x.not = true; i++; } const c = src[i++]; if (c === 's') { const d = src[i++], p1 = till(d), p2 = till(d), m = /^[gpiI0-9]*/.exec(src.slice(i))[0]; i += m.length; x.c = 's'; x.g = m.includes('g'); x.p = m.includes('p'); x.re = re(p1, E, (x.g ? 'g' : '') + (/i/i.test(m) ? 'i' : '')); x.to = p2; } else if (c === 'p' || c === 'd' || c === 'q') x.c = c; else bad('这里的 sed 只支持 s、p、d、q'); C.push(x); }
        const L = inp(r), out = [], hit = (x, n, l, last) => { const t = v => (v === '$' ? n === last : typeof v === 'number' ? n === v : v.test(l)); if (x.a == null) return true; if (x.b == null) return t(x.a); if (x.on) { if (typeof x.b === 'number' ? n >= x.b : t(x.b)) x.on = false; return typeof x.b === 'number' ? n <= x.b : true; } if (t(x.a)) { x.on = !(typeof x.b === 'number' && x.b <= n) && !(x.b === '$' && n === last); return true; } return false; };
        for (let k = 0; k < L.length; k++) { let l = L[k], del = false, quit = false; for (const x of C) { if (hit(x, k + 1, l, L.length) === !!x.not) continue; if (x.c === 'd') { del = true; break; } if (x.c === 'q') { quit = true; break; } if (x.c === 'p') out.push(l); else { let n = 0; l = l.replace(x.re, (...m) => { n++; return x.to.replace(/\\(\d|n|t|&|\\|.)|&/g, (z, q) => (z === '&' ? m[0] : /\d/.test(q) ? (q === '0' ? m[0] : m[+q] || '') : q === 'n' ? '\n' : q === 't' ? '\t' : q)); }); if (n && x.p) out.push(l); } } if (!del && !o.n) out.push(l); if (quit) break; } return out.flatMap(l => l.split('\n'));
      },
    };
    return (src, files) => {
      const S = [], P = lex(src); let prev = null; for (const { a, t } of P) { const c = a[0], st = { t, out: [], err: null }; S.push(st); try { if (!Object.prototype.hasOwnProperty.call(CMD, c)) bad('这里没有 ' + c + '，能用的有 ' + Object.keys(CMD).join('、')); const from = prev; st.out = CMD[c](a.slice(1), f => { const L = f.filter(x => x !== '-'); if (!L.length) return from || bad(c + ' 没有东西可读：第一个命令后面要写文件名 access.log'); return L.flatMap(n => (Object.prototype.hasOwnProperty.call(files, n) ? files[n] : bad(n + '：没有这个文件，这里只有 access.log'))); }); prev = st.out; } catch (e) { st.err = e.message; break; } } return S;
    };
  })();
  const ASK = [['谁访问得最多', "awk '{print $1}' access.log | sort | uniq -c | sort -rn | head -3", '取出 IP，排序，数个数，再按个数倒着排。10.0.0.5 最多。试试把第一个 {sort} 删掉，看看会数成什么样。'], ['哪些请求出了 5xx', "awk '$9 >= 500 {print $1, $7, $9}' access.log", '第 9 列是状态码。大于等于 500 的只有 4 条，==其中 3 条都是 /api/pay==，方向就有了。'], ['最慢的 3 个', "awk '{print $11, $7}' access.log | sort -rn | head -3", '最后一列是耗时（秒）。==正好 3 秒、5 秒这种整数，多半是超时==，不是真的算了那么久。'], ['每个接口错了几次', "awk '{n[$7]++} $9 >= 500 {e[$7]++} END {for (k in n) print e[k]+0, n[k], k}' access.log | sort -rn | head -4", '用两个数组分别记总数和错误数，最后一起输出。三列分别是：错误数、总数、接口。'], ['平均耗时', "awk '{s += $11} END {print s/NR}' access.log", '{NR} 是一共读了多少行。平均 0.46 秒，看着还行，可是大多数请求只要几十毫秒：==平均值被几个超时的拉高了==。'], ['每分钟多少个请求', "cut -d: -f2,3 access.log | uniq -c", '用冒号切开，第 2、3 段正好是小时和分钟。日志本来就是按时间写的，相同的已经挨在一起，==所以这次不用先 sort==。'], ['有人在扫描吗', "grep ' 404 ' access.log | awk '{print $1, $7}'", '==172.16.0.9 一直在找不存在的页面==：后台登录页、.env、备份文件。这是典型的扫描，该封掉它。'], ['去掉健康检查', "grep -v /health access.log | wc -l", '{-v} 表示「不要这些」。26 行里有 5 行是健康检查，剩下 21 行。']];
  CS.demo('ops-pipe', {
    type: 'widget', model: { sh, LOG, ASK }, title: '真的能敲：从 26 行日志里找答案', intro: '支持 cat、grep、awk、cut、sort、uniq、head、tail、wc、tr、sed 的常用写法，按英文字母的字节顺序排序。日志是编出来的。',
    mount(root) {
      const inp = el('textarea.w-text', { rows: 1, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': '命令', style: { font: '15px/1.6 var(--mono)', resize: 'none', overflow: 'hidden', display: 'block', wordBreak: 'break-word' }, onkeydown: e => { if (e.key === 'Enter') e.preventDefault(); } }), grow = () => { inp.style.height = 'auto'; inp.style.height = inp.scrollHeight + 3 + 'px'; }, chips = el('div.w-chips', { style: { margin: '0 0 10px' } }), box = el('div', { style: { display: 'grid', gap: '9px', margin: '12px 0' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }); let tip = '';
      const pre = (L, n) => el('pre', { style: { margin: 0, padding: '8px 12px', font: '12.8px/1.6 var(--mono)', overflowX: 'auto', whiteSpace: 'pre', background: 'none' } }, L.slice(0, n).join('\n') + (L.length > n ? '\n……还有 ' + (L.length - n) + ' 行' : ''));
      const run = () => {
        grow(); box.textContent = ''; let S; try { S = sh(inp.value, { 'access.log': LOG }); } catch (e) { msg.innerHTML = CS.inline(CS.esc ? CS.esc(e.message) : e.message); return; }
        S.forEach((s, i) => { const last = i === S.length - 1; box.append(el('div', { style: { border: '1px solid ' + (s.err ? 'var(--bad)' : last ? 'var(--D)' : 'var(--rule)'), borderRadius: '8px', background: 'var(--panel)', overflow: 'hidden' } }, el('div', { style: { display: 'flex', gap: '10px', justifyContent: 'space-between', padding: '7px 12px', background: 'var(--bg3)', font: '600 13px/1.5 var(--mono)' } }, el('span', { style: { overflowWrap: 'anywhere' } }, (i ? '| ' : '') + s.t), el('span', { style: { whiteSpace: 'nowrap', color: s.err ? 'var(--bad)' : 'var(--ink2)' } }, s.err ? '出错' : s.out.length + ' 行')), s.err ? el('div', { style: { padding: '8px 12px', color: 'var(--bad)', fontSize: '14px' } }, s.err) : s.out.length ? pre(s.out, last ? 12 : 4) : el('div', { style: { padding: '8px 12px', color: 'var(--ink3)', fontSize: '14px' } }, '没有输出'))); });
        msg.innerHTML = CS.inline(tip || '从上往下看：==上一段的输出，就是下一段的输入==。');
      };
      const show = k => { inp.value = ASK[k][1]; tip = ASK[k][2]; [...chips.children].forEach((b, j) => b.setAttribute('aria-pressed', String(j === k))); run(); };
      ASK.forEach(([t], k) => chips.append(el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => show(k) }, t))); inp.addEventListener('input', () => { tip = ''; [...chips.children].forEach(b => b.setAttribute('aria-pressed', 'false')); run(); });
      root.append(chips, el('label.w-in', { style: { display: 'block' } }, '命令（可以改）', inp), box, msg); show(0); requestAnimationFrame(grow); addEventListener('resize', grow); return () => removeEventListener('resize', grow);
    },
  });

  /* ---------- systemd 重启限制：照 ratelimit.c 的数法 ---------- */
  const restarts = (live, gap, burst, win, T) => { const L = []; let t = 0, b = -1, n = 0; while (t <= T) { if (b < 0 || t - b > win + 1e-9) { b = t; n = 1; } else n++; if (n > burst) return { L, stop: t }; L.push(t); t = +(t + live + gap).toFixed(4); } return { L, stop: null }; };
  CS.demo('ops-restart', {
    type: 'widget', model: restarts, title: '程序一启动就崩，systemd 会重启几次', intro: '规则：10 秒的窗口里最多启动 5 次，超过就拒绝。这两个数字是默认值，在服务文件里可以改。',
    mount(root, { controls }) {
      const v = {}, bar = el('div.d-panel'), W = 940, svg = CS.S('svg', { viewBox: '0 0 940 150', role: 'img', 'aria-label': '每次启动的时间' }), stage = el('div.d-stage', { style: { border: '1px solid var(--rule)', borderRadius: '8px', margin: '12px 0' } }, el('div.d-svg', svg)), msg = el('div.w-msg', { 'aria-live': 'polite' }); stage.style.setProperty('--minw', '660px'); const s = new CS.Scene(svg, 940, 150), X = t => 40 + t / 30 * 860; let nodes = [];
      s.line(40, 104, 900, 104, { tone: 'gray', lw: 2 }); for (let t = 0; t <= 30; t += 5) { s.line(X(t), 98, X(t), 110, { tone: 'gray', lw: 1.5 }); s.text(X(t), 128, t + ' 秒', { size: 13, cls: 'mut' }); }
      const draw = () => {
        nodes.forEach(n => n.remove()); nodes = []; const R = restarts(v.live, v.gap, v.off ? 1e9 : 5, 10, 30); R.L.forEach((t, i) => { const g = s.group(X(t), 0, { layer: 'mid' }).tone('green'); g.el.append(CS.S('rect', { x: -3, y: 46, width: Math.max(6, v.live / 30 * 860), height: 48, rx: 3, style: 'fill:var(--f);stroke:var(--e);stroke-width:1.5' })); nodes.push(g); }); if (R.stop != null) { nodes.push(s.chip(Math.min(840, X(R.stop) + 86), 30, '第 6 次被拒绝，不再重启', { tone: 'red', size: 13.5 })); nodes.push(s.line(X(R.stop), 40, X(R.stop), 104, { tone: 'red', lw: 2.5 })); }
        msg.innerHTML = CS.inline(v.off ? '关掉限制（{StartLimitIntervalSec=0}）以后会一直试下去。配上几秒的间隔，既不会放弃，也不会把 CPU 和日志刷爆。' : R.stop != null ? '第 ' + R.stop.toFixed(1) + ' 秒就放弃了，日志里写着 {Start request repeated too quickly}。==比如数据库重启只要 20 秒，它却等不到那时候==。把间隔调大试试。' : '每次隔得够久，10 秒里到不了 5 次，所以会==一直重启下去==。依赖的服务恢复以后，它自己就好了。');
      };
      controls(bar, [{ type: 'range', key: 'gap', label: 'RestartSec', min: 0.1, max: 5, step: 0.1, value: 0.1, fmt: x => x.toFixed(1) + ' 秒' }, { type: 'range', key: 'live', label: '启动后多久崩', min: 0.1, max: 4, step: 0.1, value: 0.2, fmt: x => x.toFixed(1) + ' 秒' }, { type: 'toggle', key: 'off', label: '关掉次数限制', value: false }], v, draw); root.append(bar, stage, msg); draw(); return () => s.destroy();
    },
  });

  /* ---------- cron ---------- */
  const CF = [['分钟', 0, 59], ['小时', 0, 23], ['日', 1, 31], ['月', 1, 12, 'jan feb mar apr may jun jul aug sep oct nov dec'], ['星期', 0, 7, 'sun mon tue wed thu fri sat']];
  const cronP = s => { const a = s.trim().split(/\s+/); if (a.length !== 5) throw new Error('要写 5 段：分钟 小时 日 月 星期，现在是 ' + (s.trim() ? a.length : 0) + ' 段'); return a.map((f, i) => { const [n, lo, hi, nm] = CF[i], val = x => { const k = nm ? nm.split(' ').indexOf(x.toLowerCase()) : -1; if (k >= 0) return k + (i === 3 ? 1 : 0); if (!/^\d+$/.test(x) || +x < lo || +x > hi) throw new Error(n + '这一段写错了：' + x + '，只能是 ' + lo + ' 到 ' + hi); return +x; }, S = new Set(); f.split(',').forEach(p => { const m = /^(\*|[^/\-]+(?:-[^/\-]+)?)(?:\/(\d+))?$/.exec(p); if (!m || m[2] === '0') throw new Error(n + '这一段写错了：' + (p || '空的')); let a0 = lo, b0 = i === 4 && m[1] === '*' ? 6 : hi; if (m[1] !== '*') { const [x, y] = m[1].split('-'); a0 = val(x); b0 = y != null ? val(y) : m[2] ? hi : a0; if (b0 < a0) throw new Error(n + '的范围写反了：' + p); } for (let k = a0; k <= b0; k += +(m[2] || 1)) S.add(i === 4 ? k % 7 : k); }); return { S, star: f[0] === '*', src: f }; }); };
  const cronN = (P, from, n) => { const [mi, h, d, mo, w] = P, out = [], or = !d.star && !w.star, M = [...mi.S].sort((a, b) => a - b), H = [...h.S].sort((a, b) => a - b), D = new Date(from); D.setUTCHours(0, 0, 0, 0); for (let i = 0; i < 366 * 9 && out.length < n; i++, D.setUTCDate(D.getUTCDate() + 1)) { if (!mo.S.has(D.getUTCMonth() + 1)) continue; const x = d.S.has(D.getUTCDate()), y = w.S.has(D.getUTCDay()); if (or ? !(x || y) : !(x && y)) continue; for (const hh of H) for (const mm of M) { const t = D.getTime() + (hh * 60 + mm) * 6e4; if (t > from && out.length < n) out.push(t); } } return out; };
  const NOW = Date.UTC(2026, 11, 31, 10, 0), WD = '日一二三四五六', dd = t => { const x = new Date(t), p = k => String(k).padStart(2, '0'); return [x.getUTCFullYear() + '-' + p(x.getUTCMonth() + 1) + '-' + p(x.getUTCDate()), '星期' + WD[x.getUTCDay()], p(x.getUTCHours()) + ':' + p(x.getUTCMinutes())]; };
  CS.demo('ops-cron', {
    type: 'widget', model: { cronP, cronN, NOW }, title: '这个任务到底什么时候跑', intro: '假设现在是 2026-12-31（星期四）10:00。顺序是：分钟、小时、日、月、星期。',
    mount(root) {
      const inp = el('input', { type: 'text', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', 'aria-label': 'cron 表达式', style: { width: '100%', font: '600 20px/1.5 var(--mono)', letterSpacing: '.06em' } }), chips = el('div.w-chips', { style: { margin: '10px 0 12px' } }), cells = el('div.w-grid', { style: { gridTemplateColumns: 'repeat(auto-fit, minmax(104px, 1fr))', margin: '0 0 12px' } }), out = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(236px, 1fr))', gap: '6px', margin: '0 0 12px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' });
      const EX = [['0 3 * * *', '每天凌晨三点'], ['*/5 * * * *', '每 5 分钟'], ['0 0 13 * 5', '13 号和星期五'], ['* 3 * * *', '少写一个 0'], ['*/7 * * * *', '每 7 分钟'], ['0 9-18/3 * * 1-5', '工作日'], ['0 0 31 * *', '每月 31 号'], ['0 0 30 2 *', '2 月 30 号']];
      const run = () => {
        cells.textContent = ''; out.textContent = ''; [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(EX[i][0] === inp.value.trim()))); let P; try { P = cronP(inp.value); } catch (e) { msg.textContent = e.message + '。'; return; }
        P.forEach((f, i) => cells.append(el('div.w-cell', el('span', CF[i][0]), el('b', { style: { fontFamily: 'var(--mono)' } }, f.src)))); const L = cronN(P, NOW, 8), [mi, h, d, mo, w] = P, st = /^\*\/(\d+)$/.exec(mi.src);
        L.forEach((t, i) => { const [a, b, c] = dd(t); out.append(el('div', { style: { display: 'flex', gap: '10px', alignItems: 'baseline', padding: '7px 12px', border: '1px solid var(--rule)', borderRadius: '7px', background: 'var(--panel)', fontSize: '14px' } }, el('b', { style: { font: '700 16px var(--num)' } }, c), el('span', a), el('span', { style: { color: 'var(--ink2)' } }, b))); });
        msg.innerHTML = CS.inline(!L.length ? '==永远不会执行==：没有这样的日子。cron 不会报错，它只是安静地不干活。' : !d.star && !w.star ? '日和星期都写了，是==「或」==：满足一个就执行。想要「13 号并且星期五」，只能写一个，在脚本开头再判断另一个。' : mi.star && mi.src === '*' && !(h.src === '*') ? '分钟那一段是星号，所以在这个小时里==每一分钟都会跑，一共 60 次==。多半是想写 0。' : st && 60 % +st[1] ? '每到整点就从 0 重新数，所以==最后一段的间隔会变短==：' + (Math.floor(59 / +st[1]) * +st[1]) + ' 分之后就是下一个 0 分，只隔 ' + (60 - Math.floor(59 / +st[1]) * +st[1]) + ' 分钟。' : d.src === '31' ? '没有 31 号的月份会直接==跳过==。想要「每月最后一天」，常见写法是每天都跑，脚本里先判断明天是不是 1 号。' : '一共会这样一直跑下去。改几个数字试试。');
      };
      EX.forEach(([c, t]) => chips.append(el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { inp.value = c; run(); } }, t))); inp.addEventListener('input', run); root.append(el('label.w-in', { style: { display: 'block' } }, 'cron 表达式（可以改）', inp), chips, cells, out, msg); inp.value = EX[2][0]; run();
    },
  });

  /* ---------- 磁盘满了 ---------- */
  const DK = k => (k === 'log' ? { k, cap: 40, seen: { '/var/log/app.log': 22, '/var/log/app.log.1.gz': 3, '/data': 8, '/usr': 4, '/home': 3 }, ghost: 0, ino: 9, tmp: 0, n: 0, app: true, how: '' } : { k, cap: 40, seen: { '/data': 12, '/usr': 4, '/var/spool/postfix': 5, '/home': 1 }, ghost: 0, ino: 100, tmp: 0, n: 0, app: true, how: '' });
  const used = d => +(Object.values(d.seen).reduce((a, b) => a + b, 0) + d.ghost).toFixed(1), full = d => used(d) >= d.cap || d.ino >= 100;
  const dkCmd = (d, c) => {
    d.n++; const u = used(d), pc = Math.round(u / d.cap * 100), G = x => (x ? (x >= 10 ? Math.round(x) : x.toFixed(1)) + 'G' : '0');
    if (c === 'df') return ['$ df -h /', 'Filesystem  Size  Used Avail Use% Mounted on', '/dev/vda1    40G  ' + G(u).padStart(4) + '  ' + G(d.cap - u).padStart(4) + '  ' + pc + '% /'];
    if (c === 'dfi') return ['$ df -i /', 'Filesystem   Inodes   IUsed   IFree IUse% Mounted on', '/dev/vda1   2621440 ' + String(Math.round(26214.4 * d.ino)).padStart(7) + ' ' + String(2621440 - Math.round(26214.4 * d.ino)).padStart(7) + '  ' + Math.round(d.ino) + '% /'];
    if (c === 'du') return ['$ du -ah --max-depth=3 / | sort -rh | head -4', ...Object.entries(d.seen).filter(x => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => G(v) + '\t' + k), '（全部加起来 ' + G(u - d.ghost) + '）'];
    if (c === 'rm') { if (d.k !== 'log') return ['$ rm /var/spool/postfix/maildrop/*', '-bash: /usr/bin/rm: Argument list too long']; if (!('/var/log/app.log' in d.seen)) return ['$ rm /var/log/app.log', "rm: cannot remove '/var/log/app.log': No such file or directory"]; d.ghost += d.seen['/var/log/app.log']; delete d.seen['/var/log/app.log']; return ['$ rm /var/log/app.log', '（没有任何输出，看起来成功了）']; }
    if (c === 'lsof') return d.ghost ? ['$ lsof +L1', 'COMMAND  PID USER  FD  TYPE   SIZE/OFF NLINK NAME', 'java    2031  app  3w   REG ' + String(Math.round(d.ghost * 1073741824)).padStart(11) + '     0 /var/log/app.log (deleted)'] : ['$ lsof +L1', '（没有：所有打开的文件都还有名字）'];
    if (c === 'trunc') { if (d.ghost) { d.ghost = 0; d.how = 'fd'; return ['$ : > /proc/2031/fd/3', '（没有输出）']; } if (d.seen['/var/log/app.log']) { d.seen['/var/log/app.log'] = 0; d.how = 'trunc'; return ['$ : > /var/log/app.log', '（没有输出）']; } return ['$ : > /var/log/app.log', '（文件已经是空的）']; }
    if (c === 'restart') { d.app = false; const g0 = d.ghost; d.ghost = 0; if (g0) { d.how = 'restart'; if (!('/var/log/app.log' in d.seen)) d.seen['/var/log/app.log'] = 0; } return ['$ systemctl restart app', full(d) ? '（启动失败：写不了日志文件，No space left on device）' : '（重启了，用户感觉到了几秒中断）']; }
    if (c === 'find') { if (d.k === 'log') return ['$ find /var/spool -xdev -type f | wc -l', '37']; return ['$ find /var/spool -xdev -type f | wc -l', d.ino > 50 ? '2514083' : '12']; }
    if (c === 'fdel') { if (d.k === 'log') return ['$ find /var/spool/postfix/maildrop -type f -delete', '（本来就没几个文件）']; d.ino = 4; d.seen['/var/spool/postfix'] = 0; d.how = 'find'; return ['$ find /var/spool/postfix/maildrop -type f -delete', '（跑了好几分钟，没有输出）']; } return [];
  };
  CS.demo('ops-disk', {
    type: 'widget', model: { DK, dkCmd, used, full }, title: 'No space left on device，你来救', intro: '点命令，看输出，想办法让程序重新能写文件，最好不重启它。输出是简化过的。',
    mount(root, { segCtl }) {
      let d = DK('log'), log = []; const top = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginBottom: '12px' } }), bars = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '12px', marginBottom: '12px' } }), term = el('pre', { tabindex: 0, 'aria-live': 'polite', style: { margin: 0, height: '236px', overflow: 'auto', background: '#14181a', color: '#d9e2dc', borderRadius: '8px', padding: '12px 14px', font: '13px/1.6 var(--mono)', whiteSpace: 'pre' } }), btns = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', margin: '12px 0' } }), msg = el('div.w-msg');
      const B = [['df', 'df -h 看空间'], ['dfi', 'df -i 看 inode'], ['du', 'du 找大目录'], ['lsof', 'lsof 找没释放的'], ['find', '数一数小文件'], ['rm', 'rm 删掉'], ['trunc', '清空日志'], ['fdel', 'find 逐个删'], ['restart', '重启程序']];
      const bar = (t, p, s) => el('div', el('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '13.5px', marginBottom: '4px' } }, el('span', t), el('b', s)), el('div', { style: { height: '14px', borderRadius: '7px', background: 'var(--bg3)', overflow: 'hidden' } }, el('div', { style: { height: '100%', width: Math.min(100, p) + '%', background: p >= 100 ? 'var(--bad)' : 'var(--ok)', transition: 'width .3s' } })));
      const draw = last => {
        const f = full(d), u = used(d); bars.textContent = ''; bars.append(bar('空间', u / d.cap * 100, Math.round(u / d.cap * 100) + '%'), bar('inode', d.ino, Math.round(d.ino) + '%'), el('div', { style: { alignSelf: 'center', fontWeight: 700, color: f ? 'var(--bad)' : 'var(--ok)' } }, f ? '程序写不了文件，在报错' : '程序恢复正常')); term.textContent = log.join('\n'); term.scrollTop = term.scrollHeight;
        msg.innerHTML = CS.inline(!f ? (d.how === 'restart' ? '空间回来了，因为==重启让旧的文件句柄关闭了==。代价是几秒钟的中断。其实有不用重启的办法，再来一次试试「清空日志」。' : d.how === 'fd' ? '漂亮。文件名虽然没了，还能从 {/proc/进程号/fd} 里找到它，==直接清空，不用重启==。用了 ' + d.n + ' 步。' : d.how === 'find' ? '好了。根源是什么？==某个定时任务每次都有输出，cron 就每次发一封本机邮件==，没人收，堆了两百多万个小文件。去把那个任务的输出处理掉。' : '最省事的做法：==清空，而不是删除==。空间立刻还回来，程序毫无感觉。接下来给日志配上轮转。用了 ' + d.n + ' 步。') : last === 'rm' ? (d.k === 'log' ? '删是删了，再看一眼 {df}：==空间一点都没回来==。用 {lsof} 看看为什么。' : '星号被展开成两百多万个名字，==一条命令装不下==。换成 {find}，它边找边删。') : last === 'du' && d.ghost ? '{du} 加起来只有 ' + (u - d.ghost).toFixed(0) + 'G，{df} 却说用了 40G。==差的 22G，就是没有名字、却还开着的文件==。' : last === 'df' && d.k !== 'log' ? '空间才用了一半多，为什么写不进去？==空间不是唯一会用光的东西==。' : last === 'dfi' && d.ino >= 100 ? '找到了：==inode 用光了==。每个文件不管多小，都要占一个。接下来找是哪里有几百万个小文件。' : last === 'restart' ? '重启也没用，程序反而起不来了。==先弄清楚原因，再动手==。' : last === 'lsof' && d.ghost ? '它的链接数是 0，还被 java 开着。可以重启程序，也可以==直接清空它==。' : last === 'du' && d.k === 'log' ? '22G 的 app.log，就是它。怎么处理？==程序正开着它在写==。' : '先看清楚是==什么==用光了，再决定删什么。');
      };
      const act = c => { log.push(...dkCmd(d, c), ''); draw(c); }, reset = k => { d = DK(k); log = [d.k === 'log' ? '应用日志：java.io.IOException: No space left on device' : '应用日志：open /data/upload/tmp: No space left on device', '']; draw(); };
      top.append(segCtl('场景', [['log', '场景一'], ['ino', '场景二']], 'log', reset), el('button.c-btn', { type: 'button', onclick: () => reset(d.k) }, '重来')); B.forEach(([c, t]) => btns.append(el('button.c-btn', { type: 'button', style: { background: 'var(--panel)', color: 'var(--ink)', border: '1px solid var(--rule)' }, onclick: () => act(c) }, t))); root.append(top, bars, term, btns, msg); reset('log');
    },
  });

  /* ---------- 权限 ---------- */
  const can = (mode, who, dir) => { const b = who === 'root' ? null : (mode >> { u: 6, g: 3, o: 0 }[who]) & 7; if (who === 'root') return dir ? [true, true, true] : [true, true, !!(mode & 0o111)]; return dir ? [!!(b & 4), !!(b & 1), (b & 3) === 3] : [!!(b & 4), !!(b & 2), !!(b & 1)]; };
  const lsm = (m, dir, st) => (dir ? 'd' : '-') + [6, 3, 0].map((s, i) => { const b = (m >> s) & 7; return (b & 4 ? 'r' : '-') + (b & 2 ? 'w' : '-') + (i === 2 && st && dir ? (b & 1 ? 't' : 'T') : b & 1 ? 'x' : '-'); }).join('');
  CS.demo('ops-chmod', {
    type: 'widget', model: { can, lsm }, title: '勾一勾，看谁能做什么', intro: '系统只看你是哪一种人，==对上第一个就停==：是主人就用主人那组，哪怕别的组更宽松。',
    mount(root, { segCtl }) {
      let m = 0o644, dir = false, st = false; const G = [['u', '主人'], ['g', '同组的人'], ['o', '其他人']], top = el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px 18px', alignItems: 'center', marginBottom: '12px' } }), big = el('div', { style: { font: '700 22px/1.5 var(--mono)', overflowWrap: 'anywhere' } }), three = el('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', margin: '12px 0' } }), chips = el('div.w-chips', { style: { margin: '0 0 10px' } }), msg = el('div.w-msg', { 'aria-live': 'polite' }), PRE = [[0o644, 0, '644'], [0o600, 0, '600'], [0o755, 0, '755'], [0o700, 0, '700'], [0o777, 0, '777'], [0o777, 1, '1777'], [0o077, 0, '077']];
      const draw = () => {
        big.textContent = lsm(m, dir, st) + '   chmod ' + (st && dir ? '1' : '') + m.toString(8).padStart(3, '0') + (dir ? ' logs/' : ' run.sh'); three.textContent = ''; [...chips.children].forEach((b, i) => b.setAttribute('aria-pressed', String(PRE[i][0] === m && !!PRE[i][1] === (st && dir))));
        const W = dir ? ['列出里面有什么', '进去，打开里面的文件', '新建、删除里面的文件'] : ['看内容', '改内容', '当程序运行'];
        G.forEach(([k, n], gi) => { const sh0 = 6 - gi * 3, b = (m >> sh0) & 7, c = can(m, k, dir); three.append(el('div', { style: { border: '1px solid var(--rule)', borderRadius: '9px', background: 'var(--panel)', padding: '12px 14px' } }, el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } }, el('b', n), el('b', { style: { font: '700 24px var(--num)' } }, String(b))), el('div', { style: { display: 'flex', gap: '6px', margin: '8px 0 10px' } }, ...[[4, 'r'], [2, 'w'], [1, 'x']].map(([v, t]) => el('button', { type: 'button', 'aria-pressed': String(!!(b & v)), 'aria-label': n + ' ' + { r: '读', w: '写', x: '执行' }[t], onclick: () => { m ^= v << sh0; draw(); }, style: { flex: 1, padding: '7px 0', borderRadius: '7px', border: '1.5px solid ' + (b & v ? 'var(--D)' : 'var(--rule)'), background: b & v ? 'color-mix(in srgb, var(--D) 18%, var(--panel))' : 'none', color: b & v ? 'var(--ink)' : 'var(--ink3)', font: '700 15px var(--mono)', cursor: 'pointer' } }, t + ' ' + v))), ...W.map((t, i) => el('div', { style: { fontSize: '14px', lineHeight: 1.75, color: c[i] ? 'var(--ok)' : 'var(--ink3)' } }, (c[i] ? '✓ ' : '✗ ') + t)))); });
        const u = (m >> 6) & 7, g0 = (m >> 3) & 7, o = m & 7; msg.innerHTML = CS.inline((~u & (g0 | o)) & 4 ? '主人反而读不了，别人却可以。系统先看你是不是主人，==是，就只用主人那一组==，不会再往下看。（不过主人可以随时用 chmod 给自己加回来。）' : dir && st && (o & 3) === 3 ? '谁都能在里面新建，但是==只能删自己的==。最后那个 {t} 就是粘滞位，{/tmp} 就是这样配的。' : dir && (o & 3) === 3 ? '其他人能删掉里面==任何人的文件==，包括 root 的。因为删文件改的是目录，不是文件。' : !dir && (o & 2) ? '==任何人都能改它的内容==。如果 root 会定时执行这个脚本，别人就能借它拿到 root 权限。' : dir && [u, g0, o].some(b => (b & 5) === 4) ? '有 r 没有 x：能看到文件名，但是==一个都打不开==。目录通常要 r 和 x 一起给。' : dir && [u, g0, o].some(b => (b & 5) === 1) ? '有 x 没有 r：列不出来，但是==知道名字就能打开==。常用来放「有链接才能看」的文件。' : m === 0o600 ? '只有主人能碰。==SSH 私钥必须这样==，否则 ssh 会拒绝使用它。' : m === 0o644 ? '普通文件最常见的权限：主人能改，大家能看。' : m === 0o755 ? '程序和目录最常见的权限：大家都能用，只有主人能改。' : '点 r、w、x 改改看。读 4，写 2，执行 1，==加起来就是那个数字==。');
      };
      PRE.forEach(([x, s0, t]) => chips.append(el('button', { type: 'button', 'aria-pressed': 'false', onclick: () => { m = x; st = !!s0; if (s0) { dir = true; seg.paint('d'); } draw(); } }, t))); const seg = segCtl('文件还是目录', [['f', '文件'], ['d', '目录']], 'f', x => { dir = x === 'd'; draw(); }); top.append(seg); root.append(top, chips, big, three, msg); draw();
    },
  });

  /* ---------- SSH ---------- */
  CS.demo('ops-ssh', {
    title: 'SSH 的三个常用场景', size: [980, 400], minW: 720,
    options: [{ key: 'k', label: '场景', choices: [['key', '公钥登录'], ['jump', '经过跳板机'], ['fwd', '端口转发']] }],
    setup(s, o) {
      s.n.me = s.host(110, 170, 'laptop', { label: '你的电脑', tone: 'blue' });
      if (o.k === 'key') { s.n.sv = s.host(850, 170, 'server', { label: '服务器', tone: 'orange' }); s.n.pri = s.chip(110, 268, '私钥', { tone: 'red', size: 14 }).set({ o: 0 }); s.n.pub = s.chip(850, 268, '公钥', { tone: 'green', size: 14 }).set({ o: 0 }); s.n.kn = s.chip(110, 306, 'known_hosts：空的', { tone: 'gray', size: 13, w: 150 }); }
      else { s.panel(590, 60, 370, 290, '内网，外面进不来'); s.n.jp = s.host(450, 170, 'shield', { label: '跳板机', tone: 'purple' }); s.n.sv = s.host(780, 170, o.k === 'jump' ? 'server' : 'db', { label: o.k === 'jump' ? '内网服务器' : '数据库', sub: o.k === 'jump' ? '' : '5432 端口', tone: 'orange' }); if (o.k === 'jump') s.n.pri = s.chip(110, 268, '私钥一直在这里', { tone: 'red', size: 13.5 }); }
    },
    steps: o => o.k === 'key' ? [
      { t: '生成一对钥匙，公钥放到服务器上', d: '{ssh-keygen} 生成一对，默认是 Ed25519。公钥可以给任何人看，放进服务器的 {~/.ssh/authorized_keys}。==私钥留在自己电脑上，永远不要发给别人==。', async run(s) { s.n.pri.set({ o: 1 }); if (!s.instant) await s.n.pri.pop(); await s.fly(s.n.me, s.n.sv, { label: '公钥', tone: 'green', ms: 800 }); s.n.pub.set({ o: 1 }); if (!s.instant) await s.n.pub.pop(); } },
      { t: '连接时，先确认服务器是真的', d: '服务器先亮出自己的指纹。第一次见面，要你确认一下，然后记进 {known_hosts}。以后指纹变了，就会==大声警告你==。', async run(s) { await s.arrow(s.n.sv, s.n.me, { label: '我的指纹是 SHA256:x3Fq…', tone: 'orange', ms: 800 }); s.n.kn.label('known_hosts：记住了').tone('green'); if (!s.instant) await s.n.kn.pulse(1); } },
      { t: '用私钥签个名', d: '两边已经加密连上了，有一个==只属于这次连接的会话编号==。客户端用私钥对它签名，把签名发过去。', async run(s) { if (!s.instant) await s.n.pri.pulse(2); await s.fly(s.n.me, s.n.sv, { label: '签名', tone: 'purple', ms: 800 }); } },
      { t: '服务器用公钥验证', d: '对得上，说明你手里确实有那把私钥。==私钥从头到尾没有离开过你的电脑==；这个签名换一次连接就作废，偷走也没用。', async run(s) { if (!s.instant) await s.n.pub.pulse(2); s.check(850, 110); await s.fly(s.n.sv, s.n.me, { label: '登录成功', tone: 'green', ms: 700 }); } },
    ] : o.k === 'jump' ? [
      { t: '内网的机器，只允许跳板机进来', d: '公网上只露出一台跳板机。大家都从它进，==进出都有记录==，要防守的门只有一扇。', async run(s) { await s.fly(s.n.me, s.n.sv, { label: '直接连', tone: 'red', ms: 800, lost: 0.62, arc: -70 }); } },
      { t: '先和跳板机建立一条 SSH', d: '命令是 {ssh -J 跳板机 内网服务器}，也可以写进 {~/.ssh/config}，以后就不用每次敲了。', async run(s) { await s.arrow(s.n.me, s.n.jp, { label: '第一层 SSH', tone: 'purple', ms: 700 }); } },
      { t: '在里面，再套一条直达内网服务器的 SSH', d: '第二层是==你的电脑和内网服务器之间==直接加密的。跳板机只负责搬运，看到的是一堆乱码。', async run(s) { s.path('M150 190 Q 450 330 742 190', { tone: 'green', lw: 3 }); s.text(450, 300, '第二层 SSH，端到端加密', { size: 14, weight: 700, tone: 'green' }); await s.fly(s.n.me, s.n.sv, { label: '签名', tone: 'green', ms: 900, arc: 90 }); s.check(780, 104); } },
      { t: '千万不要把私钥拷到跳板机上', d: '跳板机人人都能登录。私钥放上去，==任何一个管理员都能拿走，冒充你登录所有机器==。', async run(s) { s.n.bad = s.chip(450, 96, '私钥', { tone: 'red', size: 14 }); if (!s.instant) await s.n.bad.pop(); s.cross(500, 96); } },
    ] : [
      { t: '数据库只在内网能访问', d: '你想用自己电脑上的图形工具连它，但是 5432 端口对外面是关着的。这是对的，==不要为了方便把它打开==。', async run(s) { await s.fly(s.n.me, s.n.sv, { label: '连 5432', tone: 'red', ms: 800, lost: 0.62, arc: -70 }); } },
      { t: '借 SSH 挖一条隧道', d: '{ssh -L 15432:数据库地址:5432 跳板机}：在==你自己的电脑==上开一个 15432 端口。', async run(s) { s.n.lp = s.chip(110, 268, 'localhost:15432', { tone: 'green', size: 13.5 }); if (!s.instant) await s.n.lp.pop(); s.n.tun = await s.arrow(s.n.me, s.n.jp, { label: 'SSH 隧道', tone: 'purple', ms: 700 }); } },
      { t: '图形工具连自己电脑的 15432', d: '数据从隧道里走到跳板机，==由跳板机代替你去连数据库==。对数据库来说，访问它的是跳板机。', async run(s) { await s.fly(s.n.lp, s.n.jp, { label: '查询', tone: 'green', ms: 620 }); await s.fly(s.n.jp, s.n.sv, { label: '查询', tone: 'green', ms: 620 }); await s.fly(s.n.sv, s.n.jp, { label: '结果', tone: 'orange', ms: 560 }); await s.fly(s.n.jp, s.n.lp, { label: '结果', tone: 'orange', ms: 560 }); } },
      { t: '用完就关', d: '断开 SSH，隧道就没了，什么都没有留下。公司里更规范的做法是用专门的堡垒机，==谁查了什么都有记录==。', async run(s) { s.n.lp.tone('gray').label('已关闭'); s.n.tun.remove(); if (!s.instant) await s.wait(300); } },
    ],
  });
})();
