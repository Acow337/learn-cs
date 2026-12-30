(() => {
  const CS = window.CS;

  CS.chapter({
    id: 'tcp-close', line: 'N', no: 7, freq: 3,
    name: '四次挥手与 TCP 状态机', short: '四次挥手', en: 'Connection Teardown & States', kw: 'TIME_WAIT CLOSE_WAIT FIN RST 2MSL keepalive SO_LINGER SO_REUSEADDR tcp_tw_reuse 半关闭',
    sum: 'TIME_WAIT 为什么等 2MSL、CLOSE_WAIT 堆积是谁的锅、拔网线会怎样。',
    lead: '建立连接时大家目标一致，关闭连接时却各有各的进度：我发完了，你可能还没发完。挥手的复杂都来自这里，线上最常见的 TIME_WAIT 和 CLOSE_WAIT 问题也来自这里。',
    tldr: [
      '①FIN → ②ACK →（对方继续发完数据）→ ③FIN → ④ACK → 等 2MSL。',
      '**主动关闭方**：FIN_WAIT_1 → FIN_WAIT_2 → ==TIME_WAIT==；**被动关闭方**：==CLOSE_WAIT== → LAST_ACK。',
      '四次是因为 TCP 全双工，每个方向各自关闭；被动方没有数据要发时，②③ 可以合并成**三次**。',
      'TIME_WAIT 等 2MSL：保证最后的 ACK 能重发、让旧报文在网络里消失。Linux 固定 **60 秒**。',
      '==TIME_WAIT 多是正常现象，CLOSE_WAIT 多是代码 bug==（收到 FIN 后没调 close）。',
      '{tcp_fin_timeout} 管的是 FIN_WAIT_2，**不是** TIME_WAIT。',
      '进程崩溃时内核会替它发 FIN；**主机断电或拔网线则什么都不发**，靠重传超时或 keepalive 发现。',
      '{tcp_tw_recycle} 在 NAT 下会误丢连接，Linux 4.12 已删除。',
    ],
    body: String.raw`
## 四次挥手全过程

客户端和服务端都可以主动关闭，这里以客户端先关为例。右上角可以切换到几种特殊情况。

@demo close

## 为什么要四次

TCP 是全双工的，两个方向各有一条独立的数据流。FIN 的意思只是「==我这个方向发完了==」，并不代表对方也发完了。所以：

- 收到 FIN 后，内核立刻回 ACK（第二次），表示知道了。
- 应用这时 {read()} 会返回 0，它可能还要把剩下的响应写完，再调用 {close()}，内核才发 FIN（第三次）。

第二次由**内核**自动完成，第三次要等**应用**决定，中间隔多久说不准，所以一般不能合并。如果应用收到 EOF 后立刻关闭，又赶上延迟确认机制，内核就把 ACK 和 FIN 合在一起发，抓包看到的是「三次挥手」，这很常见。

## TIME_WAIT 为什么要等 2MSL

MSL（Maximum Segment Lifetime）是报文在网络中的最长存活时间。RFC 写的是 2 分钟，Linux 把整个 TIME_WAIT 写死为 **60 秒**。等这么久有两个理由：

1. **保证被动方能正常关闭。** 最后一个 ACK 可能丢。丢了的话对方会重发 FIN，主动方必须还在，才能再回一次 ACK。一个 ACK 去程最多 1 MSL，对方重发的 FIN 回程最多 1 MSL，加起来 2 MSL。
2. **让旧连接的报文自然消失。** 如果立刻用同样的四元组新建连接，之前迟到的数据可能混进新连接。等 2MSL 后，两个方向上的旧报文都已经死掉了。

### TIME_WAIT 太多怎么办

先分清是哪一侧。

:::cols
#### 客户端（主动连下游的一方）
每条 TIME_WAIT 占一个本地端口。对同一个「目的 IP:端口」只有约 28000 个临时端口，短连接 QPS 超过 28000 ÷ 60 ≈ **470** 就可能耗尽，报 {Cannot assign requested address}。
---
#### 服务端
不占新端口，只占少量内存。几万条 TIME_WAIT 对服务端几乎没有影响，**不用急着「优化」**。
:::

正确的处理顺序：

1. **用长连接和连接池**，从根上减少建连和断连。Nginx 1.29.7 之前到后端默认是短连接，要自己在 {upstream} 里配 {keepalive}，细节见 [HTTP 版本演进](#http-evolution)。
2. 客户端侧打开 {net.ipv4.tcp_tw_reuse = 1}（需要双方开时间戳），允许新的**主动连接**复用超过 1 秒的 TIME_WAIT。默认值 2 表示只对本机环回生效。
3. 扩大 {ip_local_port_range}，或增加目的 IP、源 IP。
4. 让**客户端**先关闭连接，把 TIME_WAIT 分散到众多客户端上。

:::warn 不要用的两个「偏方」
{tcp_tw_recycle}：按对端 IP 检查时间戳递增，多个用户在同一个 NAT 后面时，时间戳互相错乱，会随机丢掉正常用户的 SYN。已在 Linux 4.12 移除。
{SO_LINGER} 设 0：关闭时直接发 RST 跳过 TIME_WAIT，缓冲区里没发完的数据也会丢掉。
:::

## CLOSE_WAIT 堆积：去查代码

CLOSE_WAIT 的意思是「对方已经关了，内核也回了 ACK，==就等应用调用 close()==」。它**没有超时**，会一直挂着直到进程退出，最终把文件描述符耗尽，报 {Too many open files}。

常见原因：异常分支里忘了关连接；{read()} 返回 0 没处理；线程卡在慢查询或死锁上，根本没机会执行到关闭；连接池没有检测已失效的连接。

~~~bash
ss -tan state close-wait | awk '{print $4}' | sort | uniq -c   # 按对端地址计数（指定状态后没有 State 列，第 4 列是对端）
ss -tanp state close-wait                                       # 看是哪个进程
~~~

## 完整状态机

选一条路径，看状态怎么一步步迁移。面试手画状态机时，先画两条主干（主动方、被动方），再补「同时关闭」。

@demo fsm

## 对方突然消失：崩溃、断电、拔网线

| 场景 | 会发 FIN 吗 | 对端怎么知道 |
|---|---|---|
| 进程崩溃或被 {kill -9} | **会**，内核负责清理并关闭所有连接（接收缓冲区有未读数据时发 RST） | 正常走挥手 |
| 主机断电、内核崩溃 | 不会 | 正在发数据：重传约 15 次、大约 **15 分钟**后放弃（{tcp_retries2}）。没发数据：毫无察觉 |
| 主机宕机后很快重启 | 不会 | 发来的数据找不到对应连接，重启后的主机回 **RST** |
| 拔掉网线 | 不会 | 连接状态不变。插回去后，如果还没超时，**照样能继续用** |

没有数据往来时靠保活探测。TCP keepalive 默认**关闭**，应用设置 {SO_KEEPALIVE} 才开启，而且默认参数很保守：空闲 {7200} 秒后才探测，每隔 {75} 秒一次，{9} 次失败才判死，合计两个多小时。所以需要及时感知的系统都在**应用层做心跳**，它还能发现「进程活着但已经卡死」这种 TCP 看不出来的情况。
`,
    myths: [
      { s: '把 tcp_fin_timeout 调小，可以缩短 TIME_WAIT 的时间。', v: false, w: '{tcp_fin_timeout} 控制的是孤儿连接停留在 **FIN_WAIT_2** 的时间。TIME_WAIT 在 Linux 内核里是写死的 60 秒常量 {TCP_TIMEWAIT_LEN}。两者默认都是 60 秒，所以长期被混为一谈。' },
      { s: '挥手一定是四个包。', v: false, w: '被动方收到 FIN 时若没有数据要发，ACK 和 FIN 会合并，只有三个包。双方同时关闭时，又会走 CLOSING 状态。' },
      { s: '服务器上有两万个 TIME_WAIT，说明系统出问题了，必须处理。', v: false, w: 'TIME_WAIT 是主动关闭方的正常状态，服务端侧只占少量内存。需要警惕的是它出现在**主动发起连接**的一侧并导致端口耗尽。' },
      { s: '拔掉网线，TCP 连接立刻就断了。', v: false, w: 'TCP 连接只是两端内核里的状态，和物理线路没有直接关系。不发数据、没开保活时，连接会一直显示 ESTABLISHED。' },
    ],
    qa: [
      { lv: 3, q: '说说四次挥手的过程和状态变化。', a: '1. 主动方发 FIN，进入 **FIN_WAIT_1**\n2. 被动方回 ACK，进入 **CLOSE_WAIT**；主动方收到后进入 **FIN_WAIT_2**\n3. 被动方处理完剩余数据，调用 close 发 FIN，进入 **LAST_ACK**\n4. 主动方回 ACK，进入 **TIME_WAIT**；被动方收到后 CLOSED\n5. 主动方等 2MSL 后 CLOSED', f: [
        { q: '为什么建立连接三次，关闭要四次？', a: '建立时服务端的 ACK 和 SYN 可以合并。关闭时被动方收到 FIN 只能先确认，自己可能还有数据没发完，FIN 要等应用决定，所以通常分开发。' },
        { q: 'FIN_WAIT_2 状态会一直等下去吗？', a: '看怎么关的。用 {close()} 关闭的连接成了孤儿连接，等 {tcp_fin_timeout}（默认 60 秒）后直接销毁；用 {shutdown(SHUT_WR)} 只关了写方向，应用还要读，会一直等对方的 FIN。' },
        { q: 'close() 和 shutdown() 有什么区别？', a: '{close()} 把文件描述符引用计数减 1，减到 0 才真正关闭两个方向；{shutdown()} 不管引用计数，直接作用在连接上，可以只关写、只关读。需要「我发完了但还要收」的半关闭场景用后者。' },
      ] },
      { lv: 3, q: 'TIME_WAIT 状态为什么存在？为什么是 2MSL？', a: '两个作用：保证最后一个 ACK 能到达对方（丢了可以重发），以及让本次连接的旧报文在网络中消失，不影响相同四元组的新连接。\n\n2MSL = ACK 去程最长 1 MSL + 对方重发 FIN 回程最长 1 MSL。', f: [
        { q: '最后一个 ACK 丢了会怎样？', a: '被动方停在 LAST_ACK，超时重发 FIN。主动方在 TIME_WAIT 收到后重发 ACK，并**重新计时 2MSL**。若主动方此时已经彻底关闭，会回 RST，被动方看到的就是连接异常。' },
        { q: '大量 TIME_WAIT 怎么处理？', a: '先看在哪侧。客户端侧会耗尽端口：优先改长连接和连接池，其次 {tcp_tw_reuse=1}、扩大端口范围。服务端侧一般不用管，内核有 {tcp_max_tw_buckets} 兜底。' },
        { q: 'tcp_tw_reuse 为什么是安全的？', a: '它只对主动发起连接的一方生效，并依赖 TCP 时间戳：新连接的时间戳一定更大，旧报文因为时间戳过期会被 PAWS 丢弃，等价于起到了 2MSL 的隔离作用。' },
      ] },
      { lv: 3, q: '线上发现大量 CLOSE_WAIT，怎么排查？', a: 'CLOSE_WAIT 说明**对端已关闭，本端应用没有调用 close**，是本端的问题。\n\n1. {ss -tanp state close-wait} 找到进程和对端地址\n2. 看对端是谁：是下游数据库、第三方接口，还是客户端\n3. 查这段代码的异常分支有没有释放连接，连接池配置是否有空闲检测\n4. 用 {jstack} 或 {pprof} 看线程是不是卡住了', f: [
        { q: '为什么重启一下就好了？', a: '进程退出时内核关闭所有描述符，自动补发 FIN。但根因没解决，会再次堆积。' },
        { q: '对端为什么会先关闭？', a: '常见是对端的空闲超时比本端短。比如 Nginx 的 {keepalive_timeout} 到点主动关闭，或者 MySQL 的 {wait_timeout}。本端连接池的最大空闲时间应该**小于**对端超时。' },
      ] },
      { lv: 2, q: '服务端重启时报 Address already in use，是为什么？', a: '服务端是主动关闭方，监听端口上还有连接处于 TIME_WAIT，默认不允许再次 bind。设置 {SO_REUSEADDR} 就能在 TIME_WAIT 存在时绑定，几乎所有服务端框架都默认打开它。', f: [
        { q: 'SO_REUSEADDR 和 SO_REUSEPORT 有什么区别？', a: '前者允许绑定处于 TIME_WAIT 的地址；后者允许**多个 socket 同时监听同一端口**，内核按四元组哈希把新连接分给它们，多进程服务器用它避免惊群、提高建连吞吐。' },
      ] },
      { lv: 2, q: '什么时候会收到 RST？', a: '- 连接一个没人监听的端口\n- 往对方已经不认识的连接发数据（对方重启过）\n- 对方在接收缓冲区还有未读数据时关闭连接\n- 对方设置 {SO_LINGER=0} 强制关闭\n- 防火墙或负载均衡主动重置空闲连接', f: [
        { q: 'Connection reset by peer 和 Broken pipe 有什么区别？', a: '前者是**读或写**时发现对方发过 RST（{ECONNRESET}）。后者是连接已经收到过 RST 或写方向已关，你**再写**时触发 {EPIPE}，并默认产生 SIGPIPE 信号。' },
      ] },
      { lv: 2, q: 'TCP 的 keepalive 和 HTTP 的 Keep-Alive 是一回事吗？', a: '不是。TCP keepalive 是**内核**的保活探测，用来发现死连接。HTTP Keep-Alive 是**应用层**的约定：一个响应结束后不关连接，继续给下一个请求用，也叫持久连接。', f: [
        { q: '有了 TCP keepalive，为什么还要应用层心跳？', a: '默认两小时太慢；它由内核应答，进程死锁了也照样回；经过代理时只能探到代理；NAT 表项可能早就过期了。应用层心跳能端到端验证业务可用。' },
      ] },
    ],
    refs: [['RFC 9293 第 3.6 节：关闭连接', 'https://www.rfc-editor.org/rfc/rfc9293#section-3.6'], ['RFC 7323：时间戳与 PAWS', 'https://www.rfc-editor.org/rfc/rfc7323'], ['Vincent Bernat：Coping with the TCP TIME-WAIT state', 'https://vincent.bernat.ch/en/blog/2014-tcp-time-wait-state-linux']],
  });

  /* ---------- 挥手 ---------- */
  const mk = s => { s.q = s.seq([{ id: 'c', x: 290, label: '客户端（主动关闭）', icon: 'laptop', tone: 'blue' }, { id: 's', x: 630, label: '服务端（被动关闭）', icon: 'server', tone: 'orange' }], { top: 32, slope: 24, gap: 28 }); s.q.state('c', 'ESTABLISHED', 'green'); s.q.state('s', 'ESTABLISHED', 'green'); };
  const nt = (s, id, str, tone = 'gray', dy = 32) => s.q.note(id, str, { tone, side: id === 's' ? 1 : -1, dy, size: 12.5 });
  const F1 = async s => { await s.q.adv(32, 160); s.q.state('c', 'FIN_WAIT_1', 'blue'); nt(s, 'c', 'close()'); await s.q.msg('c', 's', 'FIN', { sub: 'seq=500', tone: 'blue' }); };
  const F2 = async s => { s.q.state('s', 'CLOSE_WAIT', 'yellow'); await s.q.msg('s', 'c', 'ACK', { sub: 'ack=501', tone: 'green', gap: 6 }); s.q.state('c', 'FIN_WAIT_2', 'blue'); await s.q.adv(24); };
  const F3 = async s => { s.q.state('s', 'LAST_ACK', 'orange'); nt(s, 's', 'close()'); await s.q.msg('s', 'c', 'FIN', { sub: 'seq=800', tone: 'orange', gap: 8 }); };
  const F4 = (o = {}) => async s => { s.q.state('c', 'TIME_WAIT', 'red'); await s.q.msg('c', 's', 'ACK', { sub: 'ack=801', tone: 'green', gap: 6, ...o }); if (!o.lost) { s.q.state('s', 'CLOSED', 'gray'); await s.q.adv(12); } };
  const F5 = async s => { const y = s.q.y; await s.q.adv(56, 900); s.q.span('c', y, s.q.y, '等 2MSL（60 秒）', { side: 1, dx: 24 }); s.q.state('c', 'CLOSED', 'gray'); await s.q.adv(10); };
  const S = {
    ok: [
      { t: '第一次：客户端发 FIN', d: '客户端没有数据要发了，调用 {close()} 或 {shutdown(SHUT_WR)}。FIN 消耗一个序号。', run: F1 },
      { t: '第二次：服务端内核自动回 ACK', d: '服务端进入 CLOSE_WAIT，应用 {read()} 得到 0（EOF）。客户端收到 ACK 后进入 FIN_WAIT_2。此时是**半关闭**：客户端不能再发，但还能收。', run: F2 },
      { t: '服务端把剩下的数据发完', d: '==这就是第二次和第三次不能合并的原因==：对方可能还有响应没写完。', run: async s => { await s.q.msg('s', 'c', '剩余数据', { sub: 'seq=700…799', tone: 'purple', pk: '数据' }); await s.q.msg('c', 's', 'ACK', { sub: 'ack=800', tone: 'green' }); } },
      { t: '第三次：服务端应用调用 close，发 FIN', d: '服务端进入 LAST_ACK，等最后一个确认。', run: F3 },
      { t: '第四次：客户端回 ACK，进入 TIME_WAIT', d: '服务端收到后立刻释放连接。客户端不能马上走，因为它不知道这个 ACK 有没有送到。', run: F4() },
      { t: '等待 2MSL 后彻底关闭', d: '期间这个四元组不能被新连接使用。没有再收到 FIN，说明对方已经正常关闭，旧报文也都过期了。', run: F5 },
    ],
    merge: [
      { t: '客户端发 FIN', d: '和正常流程一样。', run: F1 },
      { t: '服务端把 ACK 和 FIN 合并成一个包', d: '服务端没有剩余数据，应用读到 EOF 后立即 {close()}。内核开着**延迟确认**，ACK 还没单独发出去，就搭着 FIN 一起走了。', run: async s => { s.q.state('s', 'CLOSE_WAIT', 'yellow'); await s.q.adv(28); await F3b(s); } },
      { t: '客户端直接进入 TIME_WAIT', d: '跳过了 FIN_WAIT_2。抓包时看到的「三次挥手」就是这样来的，完全正常。', run: F4() },
      { t: '等 2MSL', d: '不管三个包还是四个包，==主动关闭方都要经历 TIME_WAIT==。', run: F5 },
    ],
    lost: [
      { t: '前三次正常', d: '服务端已经发出 FIN，在 LAST_ACK 等确认。', run: async s => { await F1(s); await F2(s); await F3(s); } },
      { t: '最后一个 ACK 丢了', d: '客户端以为自己做完了该做的，开始 2MSL 计时。服务端却什么都没收到。', run: F4({ lost: 0.5 }) },
      { t: '服务端超时，重发 FIN', d: '服务端分不清是 FIN 丢了还是 ACK 丢了，只能重发 FIN。', run: async s => { const y = s.q.y; await s.q.adv(30, 500); s.q.span('s', y, s.q.y, '超时', { side: 1, dx: 24 }); await s.q.msg('s', 'c', 'FIN（重传）', { sub: 'seq=800', tone: 'orange', pk: 'FIN', gap: 8 }); } },
      { t: '客户端还在，重新 ACK 并重新计时', d: '==如果没有 TIME_WAIT，客户端早已不认识这个连接，会回 RST==，服务端就会报连接异常。', run: async s => { await s.q.msg('c', 's', 'ACK', { sub: 'ack=801', tone: 'green', gap: 6 }); s.q.state('s', 'CLOSED', 'gray'); const y = s.q.y; await s.q.adv(50, 700); s.q.span('c', y, s.q.y, '重新等 2MSL', { side: 1, dx: 24 }); s.q.state('c', 'CLOSED', 'gray'); await s.q.adv(8); } },
    ],
    cw: [
      { t: '客户端发 FIN，内核回 ACK', d: '到这里为止都由内核完成，一切正常。', run: async s => { await F1(s); await F2(s); } },
      { t: '服务端应用一直不调用 close()', d: '异常分支忘了释放、线程卡在慢 SQL、{read()} 返回 0 没处理……CLOSE_WAIT ==没有任何超时==，会一直挂着。', run: async s => { nt(s, 's', '应用卡住了\n没有 close()', 'red', 46); await s.q.adv(70, 900); } },
      { t: '客户端等不及，自己走了', d: '用 {close()} 关闭的连接在 FIN_WAIT_2 最多等 {tcp_fin_timeout}（默认 60 秒）就被内核回收。', run: async s => { s.q.span('c', s.q.y - 90, s.q.y, '60 秒', { side: 1, dx: 24 }); s.q.state('c', 'CLOSED', 'gray'); await s.q.adv(30); } },
      { t: '服务端的 CLOSE_WAIT 越积越多', d: '每条都占一个文件描述符，直到 {Too many open files}，新连接也进不来。==看到大量 CLOSE_WAIT，直接去查本端代码==。', run: async s => { const y = s.q.y + 24; for (let i = 0; i < 6; i++) { const c = s.chip(330 + i * 52, y + (i % 2) * 28, 'CLOSE_WAIT', { tone: 'yellow', mono: true, size: 12 }); if (!s.instant) c.pop(200); await s.wait(130); } s.text(460, y + 70, 'accept: Too many open files', { size: 15, weight: 700, mono: true, tone: 'red' }); } },
    ],
  };
  const F3b = async s => { s.q.state('s', 'LAST_ACK', 'orange'); nt(s, 's', 'close()'); await s.q.msg('s', 'c', 'FIN+ACK', { sub: 'seq=800  ack=501', tone: 'orange', gap: 8 }); };

  CS.demo('close', {
    title: '四次挥手与特殊情况',
    size: o => [920, { ok: 536, merge: 350, lost: 520, cw: 440 }[o.k]],
    options: [{ key: 'k', label: '情况', choices: [['ok', '正常四次'], ['merge', '合并成三次'], ['lost', '最后 ACK 丢'], ['cw', 'CLOSE_WAIT 堆积']] }],
    intro: '双方都在 ESTABLISHED。注意两侧状态名，它们就是 {ss} 命令里看到的那些。',
    setup: mk, steps: o => S[o.k],
  });

  /* ---------- 状态机 ---------- */
  const N = { CLOSED: [460, 34], LISTEN: [180, 104], SYN_SENT: [740, 104], SYN_RCVD: [180, 204], ESTABLISHED: [460, 204], FIN_WAIT_1: [180, 318], CLOSING: [430, 318], FIN_WAIT_2: [180, 428], TIME_WAIT: [430, 428], CLOSE_WAIT: [740, 318], LAST_ACK: [740, 428], END: [590, 494] };
  const E = [
    ['CLOSED', 'LISTEN', 'listen()', -34, -4], ['CLOSED', 'SYN_SENT', 'connect() / 发 SYN', 50, -4], ['LISTEN', 'SYN_RCVD', '收 SYN / 发 SYN+ACK', 86, 10],
    ['SYN_SENT', 'ESTABLISHED', '收 SYN+ACK / 发 ACK', 74, 22], ['SYN_RCVD', 'ESTABLISHED', '收 ACK', 0, 0],
    ['ESTABLISHED', 'FIN_WAIT_1', 'close() / 发 FIN', -76, -6], ['ESTABLISHED', 'CLOSE_WAIT', '收 FIN / 发 ACK', 76, -6],
    ['FIN_WAIT_1', 'FIN_WAIT_2', '收 ACK', 34, 10], ['FIN_WAIT_1', 'CLOSING', '收 FIN / 发 ACK', 0, 0], ['CLOSING', 'TIME_WAIT', '收 ACK', 34, 10], ['FIN_WAIT_2', 'TIME_WAIT', '收 FIN / 发 ACK', 0, 0],
    ['CLOSE_WAIT', 'LAST_ACK', 'close() / 发 FIN', 68, 10], ['LAST_ACK', 'END', '收 ACK', 46, 14], ['TIME_WAIT', 'END', '等 2MSL', -44, 14],
  ];
  const key = (a, b) => a + '>' + b;
  const go = (from, to, t, d) => ({ t, d, run: async s => {
    const e = s.d.e[key(from, to)]; e.tone(s.d.tone); e.line.setAttribute('stroke-width', 4);
    s.n[from].tone('gray');
    if (!s.instant) { const p = s.packet(s.n[from].x, s.n[from].y, '', { tone: s.d.tone, w: 16, h: 16, r: 8 }); await p.to({ x: s.n[to].x, y: s.n[to].y }, 650); p.remove(); }
    s.n[to].tone(s.d.tone); await s.n[to].pulse(1);
  } });
  CS.demo('fsm', {
    title: 'TCP 状态迁移图', size: [920, 526],
    options: [{ key: 'r', label: '路径', choices: [['c', '客户端（主动关）'], ['s', '服务端（被动关）'], ['b', '双方同时关']] }],
    intro: '每条边上写的是「触发事件 / 发出的动作」。左下是主动关闭方的路，右下是被动关闭方的路。',
    async setup(s, o) {
      s.d.tone = o.r === 's' ? 'orange' : 'blue'; s.d.e = {};
      for (const k in N) s.n[k] = s.box(N[k][0], N[k][1], k === 'END' ? 92 : 136, 36, { label: k === 'END' ? 'CLOSED' : k, mono: true, size: 14, r: 18 });
      for (const [a, b, l, dx, dy] of E) {
        const p = s.n[a], q = s.n[b];
        s.d.e[key(a, b)] = await s.arrow(p, q, { tone: 'gray', ms: 0, lw: 1.8 });
        s.text((p.x + q.x) / 2 + dx, (p.y + q.y) / 2 + dy - 9, l, { size: 12.5, cls: 'halo mut' });
      }
      s.n.CLOSED.tone(s.d.tone);
    },
    steps: o => o.r === 'c' ? [
      go('CLOSED', 'SYN_SENT', '调用 connect()', '发出 SYN，等待对方响应。大量 SYN_SENT 说明对方不可达或在丢包。'),
      go('SYN_SENT', 'ESTABLISHED', '收到 SYN+ACK', '回 ACK 后就可以收发数据了。'),
      go('ESTABLISHED', 'FIN_WAIT_1', '调用 close()', '主动关闭。FIN 发出、还没被确认的这段时间很短，正常很少看到这个状态。'),
      go('FIN_WAIT_1', 'FIN_WAIT_2', '收到 ACK', '对方内核确认了，但对方应用还没关闭。'),
      go('FIN_WAIT_2', 'TIME_WAIT', '收到对方的 FIN', '回最后一个 ACK，进入 TIME_WAIT。'),
      go('TIME_WAIT', 'END', '等满 2MSL', '连接彻底消失，四元组可以重新使用。'),
    ] : o.r === 's' ? [
      go('CLOSED', 'LISTEN', '调用 listen()', '开始监听端口。LISTEN 状态的 socket 不收发数据，只负责接连接。'),
      go('LISTEN', 'SYN_RCVD', '收到 SYN', '准确地说，监听 socket 自己仍在 LISTEN，内核为这个客户端新建了一个处于 SYN_RCVD 的请求。'),
      go('SYN_RCVD', 'ESTABLISHED', '收到第三次 ACK', '进入全连接队列，等待 {accept()}。'),
      go('ESTABLISHED', 'CLOSE_WAIT', '收到对方的 FIN', '内核自动回 ACK。==从这里往后走，完全取决于应用==。'),
      go('CLOSE_WAIT', 'LAST_ACK', '应用调用 close()', '发出自己的 FIN。忘了这一步，就是 CLOSE_WAIT 堆积。'),
      go('LAST_ACK', 'END', '收到最后的 ACK', '立刻关闭，==被动方不需要 TIME_WAIT==。'),
    ] : [
      go('CLOSED', 'SYN_SENT', '建立连接', '前面的过程相同。'),
      go('SYN_SENT', 'ESTABLISHED', '连接建立', '双方都可以收发。'),
      go('ESTABLISHED', 'FIN_WAIT_1', '双方几乎同时 close()', '两边都发出 FIN，都进入 FIN_WAIT_1，都在等对方的 ACK。'),
      go('FIN_WAIT_1', 'CLOSING', '没等到 ACK，先等到了 FIN', '说明对方也在主动关闭。回 ACK，进入 CLOSING。'),
      go('CLOSING', 'TIME_WAIT', '收到自己那个 FIN 的 ACK', '两边都算主动关闭方，==两边都会进入 TIME_WAIT==。'),
      go('TIME_WAIT', 'END', '等满 2MSL', '同时关闭在现实中很少见，但能解释 CLOSING 这个状态为什么存在。'),
    ],
  });
})();
