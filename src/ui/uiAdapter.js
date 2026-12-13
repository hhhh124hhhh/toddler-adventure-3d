/**
 * UI 抽象层：只暴露语义化接口，不关心玩法。
 * 当前实现 = 轻量 DOM；后期可整体替换为 VR 内的 3D Canvas / 面板，玩法层零改动。
 */
export function createUI(root, { canvasRoot, onEnterVR, onToggleMute } = {}) {
  root.innerHTML = `
    <div class="clock" data-role="clock" hidden>
      <span class="clock__time"></span>
      <span class="clock__label"></span>
    </div>

    <div class="floatlabel" data-role="float" hidden></div>

    <div class="prompt" data-role="prompt" hidden>
      <span class="prompt__text"></span>
      <span class="prompt__count" data-role="count"></span>
    </div>

    <div class="hover" data-role="hover" hidden></div>
    <div class="subtitle" data-role="subtitle" hidden>
      <div class="subtitle__text" data-role="subtitleText"></div>
      <div class="subtitle__echo" data-role="echo" hidden></div>
    </div>

    <!-- 隧道暗角已迁到 3D 生理罩（world/vfx.js），Web 与 VR 表现一致 -->
    <div class="ghost" data-role="ghost" hidden></div>
    <div class="blackout" data-role="blackout" hidden></div>

    <div class="panel panel--intro" data-role="intro" hidden>
      <div class="panel__title"></div>
      <div class="panel__sub" data-role="introSub"></div>
      <button class="panel__btn" data-role="start" type="button"></button>
    </div>

    <div class="panel panel--death" data-role="death" hidden>
      <div class="panel__title"></div>
      <div class="panel__text"></div>
      <div class="panel__divider"></div>
      <div class="panel__nag" data-role="nag"></div>
      <button class="panel__btn" data-role="retry" type="button"></button>
    </div>

    <div class="panel panel--ending" data-role="ending" hidden>
      <div class="ending__lines">
        <div class="panel__line" data-role="line1" hidden></div>
        <div class="panel__line" data-role="line2" hidden></div>
        <div class="panel__line panel__line--gold" data-role="line3" hidden></div>
      </div>
      <div class="panel__footer" data-role="footer" hidden>
        <div class="panel__badges" data-role="badges"></div>
        <button class="panel__btn" data-role="replay" type="button"></button>
      </div>
    </div>

    <!-- 右上角极简静音按钮：不抢画面 -->
    <button class="mute-btn" data-role="mute" type="button" aria-label="静音" title="静音 / 恢复">
      <span class="mute-btn__icon" data-role="muteIcon">🔊</span>
    </button>

    <button class="vr-btn" data-role="vr" type="button" hidden>进入 VR</button>
  `;

  const $ = (role) => root.querySelector(`[data-role="${role}"]`);
  const el = {
    clock: $('clock'),
    clockTime: root.querySelector('.clock__time'),
    clockLabel: root.querySelector('.clock__label'),
    float: $('float'),
    prompt: $('prompt'),
    promptText: root.querySelector('.prompt__text'),
    count: $('count'),
    hover: $('hover'),
    subtitle: $('subtitle'),
    subtitleText: $('subtitleText'),
    echo: $('echo'),
    ghost: $('ghost'),
    blackout: $('blackout'),
    intro: $('intro'),
    introTitle: root.querySelector('.panel--intro .panel__title'),
    introSub: $('introSub'),
    start: $('start'),
    death: $('death'),
    deathTitle: root.querySelector('.panel--death .panel__title'),
    deathText: root.querySelector('.panel--death .panel__text'),
    nag: $('nag'),
    retry: $('retry'),
    ending: $('ending'),
    lines: [$('line1'), $('line2'), $('line3')],
    footer: $('footer'),
    badges: $('badges'),
    replay: $('replay'),
    vr: $('vr'),
    mute: $('mute'),
    muteIcon: root.querySelector('.mute-btn__icon'),
  };

  let retryHandler = null;
  let replayHandler = null;
  let startHandler = null;
  let introButtonText = '';

  el.start.addEventListener('click', () => startHandler?.());
  el.retry.addEventListener('click', () => retryHandler?.());
  el.replay.addEventListener('click', () => replayHandler?.());
  el.vr.addEventListener('click', () => onEnterVR?.());
  el.mute.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const muted = onToggleMute ? onToggleMute() : false;
    el.mute.classList.toggle('is-muted', !!muted);
    el.muteIcon.textContent = muted ? '🔇' : '🔊';
    el.mute.setAttribute('aria-label', muted ? '取消静音' : '静音');
  });

  return {
    /** 开场浮层：标题 + 极轻副题 + 按钮；背景透明，实时 3D 病房直接透出 */
    showIntro({ title, subtitle, button, onStart }) {
      el.introTitle.textContent = title;
      el.introSub.textContent = subtitle ?? '';
      introButtonText = button;
      el.start.textContent = button;
      el.start.disabled = false;
      startHandler = onStart;
      el.intro.classList.remove('is-leaving');
      el.intro.hidden = false;
    },
    /** 模型加载门控：未就绪时按钮禁用并显示加载中。 */
    setIntroLoading(loading) {
      el.start.disabled = !!loading;
      el.start.textContent = loading ? '加载中…' : introButtonText;
    },
    /** 0.6 秒：微模糊散去 + 标题淡出（由 CSS 过渡完成，结束后再 hideIntro） */
    fadeIntro() {
      el.intro.classList.add('is-leaving');
    },
    hideIntro() {
      el.intro.hidden = true;
      el.intro.classList.remove('is-leaving');
    },

    setClock(time, label) {
      el.clock.hidden = !time;
      el.clockTime.textContent = time ?? '';
      el.clockLabel.textContent = label ?? '';
    },

    /** 底部短字幕（换字幕时自动清掉上一条微回响） */
    setSubtitle(text) {
      el.subtitle.hidden = !text;
      el.subtitleText.textContent = text ?? '';
      el.echo.hidden = true;
      el.echo.textContent = '';
    },

    /** 字幕末尾的极淡小字回响：只在安全过关转场前轻轻点一下 */
    setEcho(text) {
      el.echo.hidden = !text;
      el.echo.textContent = text ?? '';
    },

    /** 顶部急促提示（可带倒计时秒数） */
    setPrompt(text, seconds = null) {
      el.prompt.hidden = !text;
      el.promptText.textContent = text ?? '';
      el.count.textContent = seconds === null ? '' : seconds.toFixed(1);
    },
    setCountdown(seconds) {
      el.count.textContent = seconds === null ? '' : Math.max(0, seconds).toFixed(1);
    },

    setHover(text) {
      el.hover.hidden = !text;
      el.hover.textContent = text ?? '';
    },

    setFloatLabel(text) {
      el.float.hidden = !text;
      el.float.textContent = text ?? '';
    },

    /**
     * 模糊重影（血压骤降）：只用于 Web 端画布（VR 下由 3D 水杯虚影承担“眼前发花”）。
     * 暗角隧道视野不再由 CSS 负责，改由 world/vfx.js 的贴脸生理罩渲染。
     */
    setGhosting(on) {
      el.ghost.hidden = !on;
      if (canvasRoot) {
        canvasRoot.style.filter = on ? 'blur(1.8px) saturate(0.55)' : '';
        canvasRoot.classList.toggle('is-ghosting', !!on);
      }
    },

    setBlackout(on) {
      el.blackout.hidden = !on;
    },

    /** 死亡结算卡：上层冷峻真相（title + text）+ 极细横线 + 下层家常唠叨（nag） */
    showDeath({ title, text, nag, buttonLabel, onRetry }) {
      el.deathTitle.textContent = title;
      el.deathText.textContent = text;
      el.nag.textContent = nag ?? '';
      el.retry.textContent = buttonLabel;
      retryHandler = onRetry;
      el.death.hidden = false;
    },
    hideDeath() {
      el.death.hidden = true;
    },

    /** 破晓结局：逐句淡入（index = 1 / 2 / 3），给玩家留出看清刻字与消化情绪的时间 */
    showEndingLine(index, text) {
      const line = el.lines[index - 1];
      if (!line) return;
      line.textContent = text;
      line.hidden = false;
      el.ending.hidden = false;
    },

    /** 底部收尾卡片：三段结果徽章 + 重玩按钮 */
    showEndingFooter({ badges, buttonLabel, onReplay }) {
      el.badges.replaceChildren(
        ...badges.map(({ time, label }) => {
          const badge = document.createElement('span');
          badge.className = 'badge';
          const clock = document.createElement('b');
          clock.textContent = time;
          badge.append(clock, document.createTextNode(label));
          return badge;
        })
      );
      el.replay.textContent = buttonLabel;
      replayHandler = onReplay;
      el.footer.hidden = false;
      el.ending.hidden = false;
    },

    hideEnding() {
      el.ending.hidden = true;
      el.footer.hidden = true;
      el.lines.forEach((line) => {
        line.hidden = true;
        line.textContent = '';
      });
      el.badges.replaceChildren();
    },

    /** 静音状态同步（外部主动切换时用） */
    setMuted(muted) {
      el.mute.classList.toggle('is-muted', !!muted);
      el.muteIcon.textContent = muted ? '🔇' : '🔊';
      el.mute.setAttribute('aria-label', muted ? '取消静音' : '静音');
    },

    /** 仅当浏览器支持 immersive-vr 时显示 VR 入口 */
    setVRAvailable(available) {
      el.vr.hidden = !available;
    },
  };
}
