// ==UserScript==
// @name         Yani Player
// @namespace    local.yani-player
// @version      4.3.0
// @description  Yani Player for YummyAnime: episodes, audio tracks, subtitles, gestures and fullscreen playback.
// @description:ru Yani Player для YummyAnime: серии, озвучки, субтитры, жесты и полноэкранный просмотр.
// @match        https://ru.yummyani.me/*
// @match        https://old.yummyani.me/catalog/item/*
// @match        https://kodikplayer.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const channel = 'yani-player/v3';
  const kodikOrigin = 'https://kodikplayer.com';
  const siteOrigins = new Set(['https://ru.yummyani.me', 'https://old.yummyani.me']);
  const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'www.youtube-nocookie.com', 'youtu.be']);
  const timeout = 8000;
  const preferenceKey = 'yani-player.preferences';
  const progressKey = 'yani-player.progress';
  const mediaOptions = yaniMediaSettings();
  const defaultPreferences = Object.freeze({
    volume: 1, speed: 1, mute: false, autoplay: false, size: 'contain', seek: 10, language: 'auto',
    intro: false, outro: false, fullscreen: false, reverse: false, ...mediaOptions.defaults
  });
  const speeds = new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  const pictureSizes = new Set(['contain', 'cover', 'fill']);
  const seekSteps = new Set([5, 10, 15, 30]);

  if (window === window.top && siteOrigins.has(location.origin)) {
    setupSite();
  } else if (window !== window.top && location.origin === kodikOrigin) {
    setupFrame();
  }

  function send(target, origin, type, fields = {}) {
    target.postMessage({channel, type, ...fields}, origin);
  }

  function safeUrl(value, base) {
    try {
      return new URL(value, base);
    } catch {
      return null;
    }
  }

  function titleId() {
    const id = document.querySelector('meta[name="page_id"]')?.content ||
      document.querySelector('main > div[data-id]')?.dataset.id;
    return /^\d{1,10}$/.test(id || '') ? id : null;
  }

  function pickPreferences(values) {
    const preferences = mediaOptions.validate(values);
    if (typeof values?.volume === 'number' && values.volume >= 0 && values.volume <= 1) preferences.volume = values.volume;
    if (speeds.has(values?.speed)) preferences.speed = values.speed;
    for (const option of ['mute', 'autoplay', 'intro', 'outro', 'fullscreen', 'reverse', 'remaining']) {
      if (typeof values?.[option] === 'boolean') preferences[option] = values[option];
    }
    if (pictureSizes.has(values?.size)) preferences.size = values.size;
    if (['auto', 'ru', 'en'].includes(values?.language)) preferences.language = values.language;
    if (seekSteps.has(values?.seek)) preferences.seek = values.seek;
    return preferences;
  }

  function loadProgress() {
    try {
      return new Map(Object.entries(JSON.parse(localStorage.getItem(progressKey)) || {}));
    } catch {
      return new Map();
    }
  }

  function saveLocal(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // The current tab can still use the in-memory value.
    }
  }

  function progressAddress(page, src, episode) {
    const source = new URL(src.href);
    source.searchParams.delete('episode');
    const group = catalogKodikKey(source);
    return group && episode ? `${page}|${group}|${episode}` : null;
  }

  function validProgress(value) {
    return value && typeof value.time === 'number' && typeof value.length === 'number' &&
      Number.isFinite(value.time) && Number.isFinite(value.length) && value.length >= 5 && value.length < 86400 &&
      value.time >= 0 && value.time <= value.length + 1;
  }

  function loadPreferences() {
    try {
      return {...defaultPreferences, ...pickPreferences(JSON.parse(localStorage.getItem(preferenceKey)))};
    } catch {
      return {...defaultPreferences};
    }
  }

  function trailerId(entries) {
    if (!Array.isArray(entries)) return null;
    const videos = [];
    for (const entry of entries) {
      if (typeof entry?.iframe_url !== 'string') continue;
      const url = safeUrl(entry.iframe_url, location.origin);
      if (!url || url.protocol !== 'https:' || !youtubeHosts.has(url.hostname)) continue;
      const parts = url.pathname.split('/').filter(Boolean);
      const id = url.hostname === 'youtu.be' ? parts[0] :
        parts[0] === 'embed' ? parts[1] : url.searchParams.get('v');
      if (/^[\w-]{11}$/.test(id || '')) videos.push({id, teaser: /тизер|teaser/i.test(entry.number || '')});
    }
    return videos.find(video => !video.teaser)?.id || videos[0]?.id || null;
  }

  function setupSite() {
    let lightOverlay;
    let litFrame;
    let litPage;
    let lightUpdate;
    let nextIntent;
    let releaseIntent;
    let releaseCatalog;
    let sourceChange = 0;
    let handledEnd;
    let recoveryIntent;
    let lastRecovery;
    let knownTitleId;
    let knownTitlePath;
    let screenHost;
    let screenStyle;
    let preferences = loadPreferences();
    const progress = loadProgress();
    const trailers = new Map();
    const framePages = new WeakMap();
    const observeFrameRemoval = new MutationObserver(scheduleLight);

    function updateLight() {
      if (!lightOverlay) return;
      if (!litFrame?.isConnected || litPage !== location.pathname) {
        lightOverlay.remove();
        lightOverlay = null;
        observeFrameRemoval.disconnect();
        return;
      }
      const rect = litFrame.getBoundingClientRect();
      const left = Math.min(innerWidth, Math.max(0, rect.left));
      const top = Math.min(innerHeight, Math.max(0, rect.top));
      const right = Math.min(innerWidth, Math.max(left, rect.right));
      const bottom = Math.min(innerHeight, Math.max(top, rect.bottom));
      lightOverlay.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px)`;
    }

    function scheduleLight() {
      if (!lightOverlay || lightUpdate) return;
      lightUpdate = requestAnimationFrame(() => {
        lightUpdate = null;
        updateLight();
      });
    }

    addEventListener('scroll', scheduleLight, {capture: true, passive: true});
    addEventListener('resize', scheduleLight);

    function setLight(frame, enabled) {
      const samePage = litPage === location.pathname;
      litFrame = frame;
      litPage = location.pathname;
      if (Boolean(lightOverlay) === enabled) {
        updateLight();
        return;
      }

      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const leaving = document.documentElement.querySelector(':scope > [data-yani-light-leaving]');
      if (leaving && !samePage) leaving.remove();
      const overlay = lightOverlay || (samePage && leaving) || document.createElement('div');
      const from = overlay.isConnected ? Number(getComputedStyle(overlay).opacity) : 0;
      for (const animation of overlay.getAnimations()) animation.cancel();

      if (enabled) {
        lightOverlay = overlay;
        overlay.removeAttribute('data-yani-light-leaving');
        if (!overlay.isConnected) {
          overlay.setAttribute('aria-hidden', 'true');
          overlay.style.cssText = 'position:fixed;inset:0;background:#02060bd9;z-index:2147483646;pointer-events:none';
          document.documentElement.append(overlay);
        }
        observeFrameRemoval.observe(document.documentElement, {childList: true, subtree: true});
        updateLight();
        if (lightOverlay && !reduced && from < 1) {
          overlay.animate([{opacity: from}, {opacity: 1}], {duration: 260 * (1 - from), easing: 'ease-out'});
        }
        return;
      }

      lightOverlay = null;
      observeFrameRemoval.disconnect();
      if (!samePage || !frame?.isConnected || reduced || from === 0) {
        overlay.remove();
        return;
      }
      overlay.setAttribute('data-yani-light-leaving', '');
      const fade = overlay.animate([{opacity: from}, {opacity: 0}], {duration: 190 * from, easing: 'ease-in', fill: 'forwards'});
      fade.onfinish = () => {
        if (fade.playState === 'finished' && lightOverlay !== overlay) overlay.remove();
      };
    }

    function frameSource(frame) {
      const src = safeUrl(frame.getAttribute('src'), location.href);
      return src?.origin === kodikOrigin ? src : null;
    }

    function ownsScreen(frame) {
      return Boolean(document.fullscreenElement?.contains(frame));
    }

    function installScreenStyle() {
      if (screenStyle) return;
      const host = '[data-yani-screen]:fullscreen';
      const video = ':is(iframe[src^="https://kodikplayer.com/"],iframe[src^="//kodikplayer.com/"])';
      screenStyle = document.createElement('style');
      screenStyle.textContent = `
        ${host} {background:#000!important;overflow:hidden!important;padding:0!important}
        ${host} :is(div,section,article,main):has(${video}), ${host} ${video} {
          display:block!important;position:absolute!important;inset:0!important;box-sizing:border-box!important;
          width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;
          margin:0!important;padding:0!important;border:0!important;transform:none!important;z-index:2147483647!important
        }
      `;
      document.documentElement.append(screenStyle);
    }

    document.addEventListener('fullscreenchange', () => {
      const previous = screenHost;
      if (previous && document.fullscreenElement !== previous) {
        previous.removeAttribute('data-yani-screen');
        screenHost = null;
      }
      for (const frame of document.querySelectorAll('iframe[src]')) {
        if (frameSource(frame)) send(frame.contentWindow, kodikOrigin, 'fullscreen-state', {active:ownsScreen(frame)});
      }
    });

    async function changeScreen(frame, enter) {
      if (!enter) {
        if (ownsScreen(frame)) await document.exitFullscreen();
        return;
      }
      if (ownsScreen(frame)) return;
      const host = frame.closest('section, #video') || frame.parentElement;
      installScreenStyle();
      screenHost = host;
      host.setAttribute('data-yani-screen', '');
      try {
        await host.requestFullscreen();
      } catch (error) {
        host.removeAttribute('data-yani-screen');
        if (screenHost === host) screenHost = null;
        throw error;
      }
    }

    async function getPageId() {
      const id = titleId();
      if (id) return id;
      if (knownTitlePath === location.pathname && knownTitleId) return knownTitleId;
      const slug = location.pathname.split('/')[3];
      if (!/^[a-z\d_-]{1,150}$/i.test(slug || '')) return null;
      const url = new URL(`/api/anime/${slug}`, location.origin);
      const page = location.pathname;
      try {
        const response = await fetch(url.href, {signal: AbortSignal.timeout(timeout)});
        if (!response.ok) return null;
        const data = await response.json();
        const fallback = String(data.response?.anime_id || '');
        if (!/^\d{1,10}$/.test(fallback) || location.pathname !== page) return null;
        knownTitlePath = page;
        knownTitleId = fallback;
        return fallback;
      } catch {
        return null;
      }
    }

    function getTrailer(id) {
      if (!id) return Promise.resolve(null);
      if (!trailers.has(id)) {
        const url = new URL(`/api/anime/${id}/trailers`, location.origin);
        trailers.set(id, fetch(url.href, {
          headers: {Accept: 'application/json'},
          signal: AbortSignal.timeout(timeout)
        }).then(response => {
          if (!response.ok) throw new Error(`Trailer request failed with ${response.status}`);
          return response.json();
        }).then(data => trailerId(data.response)).catch(() => {
          trailers.delete(id);
          return null;
        }));
      }
      return trailers.get(id);
    }

    function subscriberFrame(source) {
      return Array.from(document.querySelectorAll('iframe[src]'))
        .find(candidate => candidate.contentWindow === source && frameSource(candidate));
    }

    function currentEpisode(frame, src) {
      const entries = getEpisodeEntries(frame, src);
      const episode = entries.find(entry => entry.current)?.number || src.searchParams.get('episode') || '';
      return {entries, episode};
    }

    function sameFrame(frame, target, src, page) {
      return frame.isConnected && frame.contentWindow === target && frameSource(frame)?.href === src.href &&
        location.pathname === page;
    }

    function recordProgress(key, value) {
      if (!key || !validProgress(value)) return;
      progress.delete(key);
      progress.set(key, {
        time: Math.max(0, Math.round(value.time * 10) / 10),
        length: Math.round(value.length * 10) / 10,
        done: value.done === true
      });
      while (progress.size > 160) progress.delete(progress.keys().next().value);
      saveLocal(progressKey, Object.fromEntries(progress));
    }

    function describe(frame, target, src, page, type = 'context') {
      const {entries, episode} = currentEpisode(frame, src);
      const appTitle = document.querySelector('h1')?.textContent.trim() ||
        (document.title.split(/\s+(?:—|\|)\s+/)[0] || 'Yani Player');
      const release = sourceCombobox(frame.closest('section,#video'), 'release')?.current || '';
      const releases = releaseCatalog?.page === page ? releaseChoices(releaseCatalog.rows, episode) : [];
      if (release && !releases.includes(release)) releases.unshift(release);
      const seasons = seasonEntries().map(({number, value, selected}) => ({number, value, selected}));
      const switched = releaseIntent && releaseIntent.page === page && releaseIntent.episode === episode &&
        releaseIntent.release === release && releaseIntent.src !== src.href && Date.now() - releaseIntent.at < 15000;
      const handover = switched ? releaseIntent : null;
      if (switched) releaseIntent = null;
      const episodeStart = Boolean(episode && nextIntent?.episode === episode && nextIntent.page === page &&
        Date.now() - nextIntent.at < 15000);
      const restart = episodeStart && nextIntent.restart === true;
      if (episodeStart) nextIntent = null;
      const address = progressAddress(page, src, episode);
      if (handover && validProgress(handover.position)) recordProgress(address, handover.position);
      const recovery = Boolean(address && recoveryIntent?.key === address && Date.now() - recoveryIntent.at < 15000);
      if (recovery) recoveryIntent = null;
      const position = progress.get(address);
      const serverPosition = Math.max(0, Number(src.searchParams.get('start_from')) || 0);
      const playlistHasOneResource = Boolean(src.searchParams.get('episode'));
      send(target, kodikOrigin, type, {
        title: appTitle.slice(0, 130),
        episode,
        release, releases, seasons,
        episodes: entries.map(({number, current, watched}) => {
          const saved = playlistHasOneResource || current ? progress.get(progressAddress(page, src, number)) : null;
          return {number, current, watched, progress: validProgress(saved) ? saved : null};
        }),
        ranges: getSkipRanges(src),
        light: Boolean(lightOverlay),
        siteFullscreen: ownsScreen(frame),
        preferences,
        position: validProgress(position) ? position : null,
        serverPosition: serverPosition < 86400 ? serverPosition : 0,
        autoStart: episodeStart || recovery || handover?.play === true || consumeSeasonStart(page),
        restart,
        recovery
      });
    }

    async function sendSourceCatalog(frame, target, src, page) {
      if (releaseCatalog?.page === page || !sourceCombobox(frame.closest('section,#video'), 'release')) return;
      const rows = await getEpisodeCatalogRows(await getPageId());
      if (!rows.length || !sameFrame(frame, target, src, page)) return;
      releaseCatalog = {page, rows};
      describe(frame, target, src, page, 'catalog');
    }

    async function selectRelease(frame, target, src, page, message) {
      const {episode} = currentEpisode(frame, src);
      const scope = frame.closest('section,#video');
      const combo = sourceCombobox(scope, 'release');
      if (!combo || releaseCatalog?.page !== page || combo.current === message.release ||
        !releaseChoices(releaseCatalog.rows, episode).includes(message.release)) return;
      const revision = ++sourceChange;
      const valid = () => revision === sourceChange && location.pathname === page && scope.isConnected;
      releaseIntent = {page, src:src.href, episode, release:message.release, play:message.play === true,
        position:message.position, at:Date.now()};
      const changed = await activateSourceOption(combo, message.release, valid);
      if (!changed) {
        if (valid()) releaseIntent = null;
        if (sameFrame(frame, target, src, page)) describe(frame, target, src, page, 'catalog');
        return;
      }
      // Both site versions may reset the episode to 1 after a change of translation.
      // Wait until the chosen release renders, then restore the requested episode.
      let requestedProvider = false;
      for (let i = 0; i < 80 && valid(); i++) {
        await sourceDelay(70);
        if (!valid() || sourceCombobox(scope, 'release')?.current !== message.release) continue;
        const provider = sourceCombobox(scope, 'provider');
        if (provider && provider.current !== 'Плеер Kodik') {
          if (!requestedProvider) {
            requestedProvider = true;
            await activateSourceOption(provider, 'Плеер Kodik', valid);
          }
          continue;
        }
        const active = [...scope.querySelectorAll('iframe[src]')].find(item => frameSource(item));
        if (!active || frameSource(active).href === src.href) continue;
        const state = currentEpisode(active, frameSource(active));
        if (state.episode === episode) return;
        const entry = state.entries.find(item => item.number === episode);
        if (entry) {
          entry.button.click();
          return;
        }
      }
    }

    const seasonIntentKey = 'yani-selected-season';

    function seasonIntent() {
      try {
        const entry = JSON.parse(sessionStorage.getItem(seasonIntentKey));
        if (entry && Date.now() - entry.at < 20000) return entry;
      } catch { /* Storage can be disabled. */ }
      return null;
    }

    function consumeSeasonStart(page) {
      const entry = seasonIntent();
      if (!entry || entry.page !== page || entry.ready !== true) return false;
      try { sessionStorage.removeItem(seasonIntentKey); } catch { /* Optional. */ }
      return entry.play === true;
    }

    async function showSelectedSeason(page) {
      const entry = seasonIntent();
      if (!entry || entry.page !== page) return;
      const valid = () => location.pathname === page && seasonIntent()?.at === entry.at;
      let scrolled = false;
      let triedRelease = false;
      let triedProvider = false;
      for (let i = 0; i < 75 && seasonIntent()?.at === entry.at; i++) {
        await sourceDelay(160);
        if (!valid() || document.querySelector('h1')?.textContent.trim() !== entry.title) continue;
        const headings = [...document.querySelectorAll('h2')];
        const watch = document.getElementById('video') || headings.find(item => item.textContent.trim() === 'Смотреть аниме')?.closest('section');
        if (!scrolled) {
          const target = watch || headings.find(item => item.textContent.trim() === 'Смотреть');
          if (target) {
            target.scrollIntoView({block:'center'});
            scrolled = true;
          }
        }
        if (!watch) continue;
        const release = sourceCombobox(watch, 'release');
        if (!release) continue;
        if (!triedRelease && entry.release && release.current !== entry.release) {
          triedRelease = true;
          if (await activateSourceOption(release, entry.release, valid)) continue;
        }
        const provider = sourceCombobox(watch, 'provider');
        if (provider && provider.current !== 'Плеер Kodik' && !triedProvider) {
          triedProvider = true;
          if (await activateSourceOption(provider, 'Плеер Kodik', valid)) continue;
        }
        const frame = [...watch.querySelectorAll('iframe[src]')].find(item => frameSource(item));
        if (!frame) continue;
        try { sessionStorage.setItem(seasonIntentKey, JSON.stringify({...entry, ready:true})); } catch { return; }
        if (framePages.get(frame) === page) describe(frame, frame.contentWindow, frameSource(frame), page, 'catalog');
        return;
      }
    }

    const resumedSeason = seasonIntent();
    if (resumedSeason?.page === location.pathname) void showSelectedSeason(resumedSeason.page);

    async function sendCatalogRanges(frame, target, src, page) {
      if (getSkipRanges(src).length) return;
      const id = await getPageId();
      if (!id || !sameFrame(frame, target, src, page)) return;
      const ranges = await getCatalogSkipRanges(src, id).catch(() => []);
      if (ranges.length && sameFrame(frame, target, src, page)) send(target, kodikOrigin, 'ranges', {ranges});
    }

    function onEnded(frame, src, page) {
      if (!preferences.autoplay || handledEnd?.page === page && handledEnd.src === src.href && Date.now() - handledEnd.at < 3000) return;
      const {entries} = currentEpisode(frame, src);
      const index = entries.findIndex(entry => entry.current);
      const next = index < 0 ? null : entries[index + 1];
      if (!next) return;
      handledEnd = {page, src: src.href, at: Date.now()};
      nextIntent = {page, episode: next.number, at: Date.now()};
      setTimeout(() => {
        if (location.pathname !== page || !preferences.autoplay || frameSource(frame)?.href !== src.href || !frame.isConnected) return;
        const state = currentEpisode(frame, src);
        if (state.episode === entries[index].number) {
          state.entries.find(entry => entry.number === next.number && !entry.current)?.button.click();
        }
      }, 700);
    }

    addEventListener('message', async event => {
      const message = event.data;
      if (event.origin !== kodikOrigin || !event.source || !location.pathname.startsWith('/catalog/item/') ||
        (message?.channel !== channel && message?.key !== 'kodik_player_video_ended')) return;
      const frame = subscriberFrame(event.source);
      if (!frame) return;
      const src = frameSource(frame);
      const page = location.pathname;
      if (message.type === 'hello') framePages.set(frame, page);
      else if (framePages.has(frame) && framePages.get(frame) !== page) return;
      if (message.type === 'fullscreen-request') {
        let accepted = false;
        try {
          await changeScreen(frame, message.enter === true);
          accepted = ownsScreen(frame) === message.enter;
        } catch { /* The child can still use its native fullscreen control. */ }
        if (sameFrame(frame, event.source, src, page)) send(event.source, kodikOrigin, 'fullscreen-state',
          {request:message.request, accepted, active:ownsScreen(frame)});
        return;
      }
      if (message.key === 'kodik_player_video_ended' || message.type === 'ended') {
        onEnded(frame, src, page);
        return;
      }
      if (message.type === 'hello') {
        if (lightOverlay) setLight(frame, litPage === page);
        describe(frame, event.source, src, page);
      }
      if (message.type === 'metadata') {
        describe(frame, event.source, src, page, 'catalog');
        void sendCatalogRanges(frame, event.source, src, page);
        void sendSourceCatalog(frame, event.source, src, page);
      }
      if (message.type === 'select-release') {
        void selectRelease(frame, event.source, src, page, message);
      }
      if (message.type === 'select-season') {
        const entry = seasonEntries().find(item => item.value === message.season && !item.selected);
        if (entry?.anchor) {
          try {
            const release = sourceCombobox(frame.closest('section,#video'), 'release')?.current;
            sessionStorage.setItem(seasonIntentKey, JSON.stringify({page:entry.value, title:entry.anchor.textContent.trim(),
              release, play:message.play === true, ready:false, at:Date.now()}));
          } catch { /* The catalog link works without stored intent. */ }
          entry.anchor.click();
          void showSelectedSeason(entry.value);
        }
      }
      if (message.type === 'select-episode') {
        const {entries} = currentEpisode(frame, src);
        const entry = entries.find(item => item.number === message.episode && !item.current);
        if (entry) {
          if (message.play === true) nextIntent = {
            page, episode: entry.number, at: Date.now(), restart: message.restart === true
          };
          entry.button.click();
        }
      }
      if (message.type === 'preferences') {
        preferences = {...preferences, ...pickPreferences(message.preferences)};
        saveLocal(preferenceKey, preferences);
      }
      if (message.type === 'progress' || message.type === 'recover') {
        const {episode} = currentEpisode(frame, src);
        const key = progressAddress(page, src, episode);
        recordProgress(key, message.progress);
        if (message.type === 'recover' && key && validProgress(message.progress) &&
          (lastRecovery?.key !== key || Date.now() - lastRecovery.at >= 300000)) {
          lastRecovery = recoveryIntent = {key, at: Date.now()};
          send(event.source, kodikOrigin, 'recover');
        }
      }
      if (message.type === 'light') {
        setLight(frame, !lightOverlay);
        send(event.source, kodikOrigin, 'light', {enabled: Boolean(lightOverlay)});
      }
      if (message.type === 'region') {
        const id = await getTrailer(await getPageId());
        if (sameFrame(frame, event.source, src, page)) {
          send(event.source, kodikOrigin, 'trailer', {id});
        }
      }
    });
  }

  function setupFrame() {
    let site;
    let context;
    let player;
    let scheduled = false;
    const referrer = safeUrl(document.referrer);

    function hello() {
      const destinations = siteOrigins.has(referrer?.origin) ? [referrer.origin] : siteOrigins;
      for (const origin of destinations) send(parent, origin, 'hello');
    }

    addEventListener('message', event => {
      const message = event.data;
      if (event.source !== parent || !siteOrigins.has(event.origin) || message?.channel !== channel) return;
      if (message.type === 'context' && !site) {
        site = event.origin;
        context = message;
        schedule();
      } else if (event.origin === site && (message.type === 'context' || message.type === 'catalog')) {
        context = {...context, ...message, autoStart: context.autoStart || message.autoStart,
          restart: context.restart || message.restart,
          recovery: context.recovery || message.recovery};
        player?.setContext(context);
      }
      if (event.origin === site && message.type === 'trailer') player?.setTrailer(message.id);
      if (event.origin === site && message.type === 'light') player?.setLight(Boolean(message.enabled));
      if (event.origin === site && message.type === 'fullscreen-state') {
        context.siteFullscreen = Boolean(message.active);
        player?.onParentFullscreen(message);
      }
      if (event.origin === site && message.type === 'recover') location.reload();
      if (event.origin === site && message.type === 'ranges' && Array.isArray(message.ranges)) {
        context = {...context, ranges: message.ranges};
        player?.setContext(context);
      }
    });

    function schedule() {
      if (!site || !document.body || scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const region = document.querySelector('.promo-error-box');
        const blocked = /^Error code:\s*n$/i.test(region?.querySelector('.error-code')?.textContent.trim() || '') &&
          /запрещено к просмотру в данной стране/i.test(region?.querySelector('.message')?.textContent || '');
        const splash = document.querySelector('.play_button');
        const video = document.querySelector('#player .main-player video.fp-engine');
        if (!blocked && !splash && !video && !player) return;
        if (!player) {
          player = mount(context, (type, fields) => send(parent, site, type, fields));
          send(parent, site, 'metadata');
        }
        player.refresh({blocked, splash, video});
      });
    }

    function ready() {
      new MutationObserver(schedule).observe(document.body, {childList: true, subtree: true});
      hello();
      schedule();
    }
    hello();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, {once: true});
    else ready();
  }

  function mount(context, notify) {
    const host = document.createElement('div');
    host.setAttribute('data-yani-player', '');
    const root = host.attachShadow({mode: 'open'});
    root.innerHTML = playerMarkup();
    const i18n = createPlayerI18n(root);
    const {t} = i18n;
    i18n.setLanguage(context.preferences?.language);
    installButtonMotion(root);
    const settingsMenu = installSettingsMenu(root, t);
    const showTop = layerVisibility(root.querySelector('[data-role="top"]'));
    const showDock = layerVisibility(root.querySelector('[data-role="bottom"]'));
    const showSettings = layerVisibility(root.querySelector('[data-role="settings-panel"]'));
    const showEpisodes = layerVisibility(root.querySelector('[data-role="episodes-panel"]'));

    const globalStyle = document.createElement('style');
    globalStyle.textContent = `
      html[data-yani-controls] .play_button,
      html[data-yani-controls] #player .main-player .fp-controls,
      html[data-yani-controls] #player .main-player .fp-header,
      html[data-yani-controls] #player .main-player .fp-play-icon,
      html[data-yani-controls] #player .main-player .fp-play {
        opacity:0 !important;pointer-events:none !important
      }
      html[data-yani-controls] #player .main-player .fp-controls *,
      html[data-yani-controls] #player .main-player .fp-play-icon *,
      html[data-yani-controls] #player .main-player .fp-header * {pointer-events:none !important}
      html[data-yani-controls][data-yani-size="contain"] #player .main-player video.fp-engine {object-fit:contain !important}
      html[data-yani-controls][data-yani-size="cover"] #player .main-player video.fp-engine {object-fit:cover !important}
      html[data-yani-controls][data-yani-size="fill"] #player .main-player video.fp-engine {object-fit:fill !important}
      html[data-yani-controls] .creative-player.active {z-index:100003}
      html:has(.creative-player.active) [data-yani-player] {display:none}
    `;
    document.documentElement.append(globalStyle);
    document.body.append(host);

    const role = name => root.querySelector(`[data-role="${name}"]`);
    const action = name => root.querySelector(`[data-action="${name}"]`);
    const seek = action('seek');
    const speed = action('speed');
    const volume = action('volume');
    const mediaEvents = ['loadedmetadata', 'durationchange', 'timeupdate', 'progress', 'play', 'pause', 'playing',
      'waiting', 'stalled', 'canplay', 'ratechange', 'volumechange', 'ended', 'emptied', 'error', 'seeked',
      'enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged'];
    let splash;
    let media;
    let blocked = false;
    let native = false;
    let pending = false;
    let pendingTimer;
    let buffering = false;
    let bufferTimer;
    let hideTimer;
    let controlsShown = true;
    let dragging = false;
    let requestedTrailer = false;
    let youtubeId;
    let episodeSignature;
    let trailerFrame;
    let panel = '';
    let preferences = {...defaultPreferences};
    let mediaConfigured = false;
    let autoplayAttempted = false;
    let startupError = false;
    let focusedToggle;
    let currentSkip;
    let skipCount;
    let skipInterval;
    const handledSkips = new Set();
    let restartRequested = false;
    let endCardDismissed = false;
    let lastProgress = -Infinity;
    let failureReported = false;
    let scrubbingGesture = false;
    let episodeFilter = '';
    let screenRequest = 0;
    let screenTimer;
    let playedSinceStart = false;
    const mediaControls = installYaniMediaControls({root, mediaOptions, t,
      readPreferences: () => preferences, save: savePreferences, reveal: showControls});

    function setContext(next) {
      context = next;
      preferences = {...preferences, ...pickPreferences(context.preferences)};
      const languageChanged = i18n.setLanguage(preferences.language);
      if (languageChanged) {
        episodeSignature = undefined;
        settingsMenu.refreshLanguage();
        if (youtubeId !== undefined) updateTrailerStatus();
        if (trailerFrame) trailerFrame.title = t('Трейлер аниме на YouTube');
      }
      action('language').value = preferences.language;
      role('context').textContent = context.title || '';
      role('episode').textContent = context.episode ? t('Серия {n}', {n: context.episode}) : '';
      displaySourceSelector(action('release'), (context.releases || []).map(value => ({value, label:value})), context.release);
      const seasons = (context.seasons || []).map(season => season.number != null
        ? {...season, label:t('Сезон {n}', {n:season.number})} : season);
      displaySourceSelector(action('season'), seasons, seasons.find(item => item.selected)?.value);
      action('autoplay').checked = preferences.autoplay;
      action('auto-intro').checked = preferences.intro;
      action('auto-outro').checked = preferences.outro;
      action('auto-fullscreen').checked = preferences.fullscreen;
      action('size').value = preferences.size;
      action('seek-step').value = String(preferences.seek);
      speed.value = String(preferences.speed);
      volume.value = String(preferences.volume);
      setLight(Boolean(context.light));
      updateEpisodes();
      if (splash || media) {
        render();
        tryAutoStart();
      }
    }

    function savePreferences(changes) {
      preferences = {...preferences, ...changes};
      context.preferences = preferences;
      notify('preferences', {preferences: changes});
    }

    function setLight(enabled) {
      const button = action('light');
      button.setAttribute('aria-pressed', String(enabled));
      button.title = t(enabled ? 'Включить свет' : 'Приглушить свет вокруг видео');
    }

    function formatTime(seconds) {
      const total = Math.floor(Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
      const minutes = Math.floor(total / 60);
      return `${minutes}:${String(total % 60).padStart(2, '0')}`;
    }

    function mediaReady() {
      return Boolean(media && Number.isFinite(media.duration) && media.duration > 0);
    }

    function activeMedia() {
      return Boolean(media && (media.currentSrc || media.readyState > 0));
    }

    function mediaPlaying() {
      return activeMedia() && !media.paused && !media.ended;
    }

    function currentEntries() {
      return Array.isArray(context.episodes) ? context.episodes : [];
    }

    function firstEntry() {
      return currentEntries().find(entry => typeof entry.number === 'string');
    }

    function bookmarkedTime() {
      if (context.position?.done) return 0;
      const local = validProgress(context.position) ? context.position.time : 0;
      return local >= 3 ? local : context.serverPosition >= 3 ? context.serverPosition : 0;
    }

    function reportProgress(force = false, type = 'progress') {
      if (!mediaReady() || (!playedSinceStart && !media.ended)) return;
      const now = performance.now();
      if (!force && now - lastProgress < 8000) return;
      if (!media.ended && !force && media.currentTime < 2) return;
      lastProgress = now;
      const progress = {time: media.currentTime, length: media.duration,
        done: media.ended || media.duration - media.currentTime <= .75};
      notify(type, {progress});
    }

    function nextEntry(direction) {
      const entries = currentEntries();
      const index = entries.findIndex(entry => entry.current);
      return index < 0 ? null : entries[index + direction] || null;
    }

    let previousFilter = episodeFilter;
    let previousReverse = preferences.reverse;
    const episodeMotionPreference = matchMedia('(prefers-reduced-motion:reduce)');
    episodeMotionPreference.addEventListener('change', () => {
      if (!episodeMotionPreference.matches) return;
      for (const animation of role('episodes-panel').getAnimations({subtree:true})) {
        if (animation.id === 'yani-episode-reorder') animation.cancel();
      }
    });

    function moveEpisodeLabels(list, previousPositions, empty) {
      const animate = (label, distance, delay) => label.animate([
        {opacity:.18, transform:`translateY(${distance}px) scale(.93)`},
        {opacity:1, transform:`translateY(${-distance * .15}px) scale(1.03)`, offset:.74},
        {opacity:1, transform:'none'}
      ], {id:'yani-episode-reorder', duration:205, delay, fill:'backwards', easing:'cubic-bezier(.18,.8,.28,1)'});
      if (!list.childElementCount) {
        if (empty && !empty.hidden) animate(empty, 5, 0);
        return;
      }
      const viewport = list.parentElement.getBoundingClientRect();
      let count = 0;
      for (let index = 0; index < list.children.length; index++) {
        const button = list.children[index];
        const bounds = button.getBoundingClientRect();
        if (bounds.top >= viewport.bottom) break;
        const previous = previousPositions.get(button.dataset.episode);
        if (bounds.bottom <= viewport.top || previous === index) continue;
        animate(button.firstElementChild, previous < index ? -7 : 7, Math.min(count++, 5) * 8);
      }
    }

    function updateEpisodes() {
      const entries = currentEntries();
      const displayed = entries.filter(entry => entry.number.toLowerCase().includes(episodeFilter));
      if (preferences.reverse) displayed.reverse();
      const viewChanged = previousFilter !== episodeFilter || previousReverse !== preferences.reverse;
      previousFilter = episodeFilter;
      previousReverse = preferences.reverse;
      const empty = role('episode-empty');
      if (empty) {
        const hideEmpty = !entries.length || displayed.length > 0;
        if (hideEmpty && !empty.hidden) {
          for (const animation of empty.getAnimations()) {
            if (animation.id === 'yani-episode-reorder') animation.cancel();
          }
        }
        empty.hidden = hideEmpty;
      }
      const signature = JSON.stringify(displayed);
      if (episodeSignature !== signature) {
        episodeSignature = signature;
        const list = role('episode-list');
        const menu = role('episodes-panel');
        const visible = panel === 'episodes' && !menu.hidden && !menu.inert;
        const previousPositions = viewChanged && visible && !episodeMotionPreference.matches
          ? new Map(Array.from(list.children, (button, index) => [button.dataset.episode, index])) : null;
        const focused = visible && list.contains(root.activeElement) ? root.activeElement.dataset.episode : undefined;
        const buttons = displayed.map(entry => {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.action = 'select-episode';
          button.dataset.episode = entry.number;
          const progress = validProgress(entry.progress) ? entry.progress : null;
          const watched = Boolean(progress ? progress.done : entry.watched);
          button.classList.toggle('watched', watched);
          const number = document.createElement('span');
          number.className = 'episode-number';
          number.textContent = entry.number;
          button.append(number);
          if (progress && !watched && progress.time >= 3) {
            const time = document.createElement('span');
            time.className = 'episode-time';
            time.textContent = formatTime(progress.time);
            const rail = document.createElement('span');
            rail.className = 'episode-progress';
            rail.setAttribute('aria-hidden', 'true');
            const mark = document.createElement('i');
            mark.style.width = `${Math.min(100, 100 * progress.time / progress.length)}%`;
            rail.append(mark);
            button.append(time, rail);
          }
          const label = watched ? 'Серия {n}, просмотренная' : progress?.time >= 3
            ? 'Серия {n}, продолжить с {time}' : 'Серия {n}';
          button.setAttribute('aria-label', t(label, {n:entry.number, time:formatTime(progress?.time || 0)}));
          if (entry.current) button.setAttribute('aria-current', 'true');
          return button;
        });
        list.replaceChildren(...buttons);
        if (focused !== undefined) {
          const target = buttons.find(button => button.dataset.episode === focused) || action('episode-search');
          target.focus({preventScroll:!viewChanged});
        }
        if (previousPositions) moveEpisodeLabels(list, previousPositions, empty);
      }
      action('prev').disabled = !nextEntry(-1);
      action('next').disabled = !nextEntry(1);
      action('prev').hidden = action('next').hidden = entries.length < 2;
      action('episodes').disabled = entries.length === 0;
      const order = action('episode-order');
      if (order) {
        order.setAttribute('aria-pressed', String(preferences.reverse));
        order.textContent = t(preferences.reverse ? 'Последние сначала' : 'Первые сначала');
      }
    }

    function pickEpisode(episode, restart = false) {
      if (!currentEntries().some(entry => entry.number === episode && !entry.current)) return;
      reportProgress(true);
      notify('select-episode', {episode, play: restart || mediaPlaying() || Boolean(media?.ended), restart});
      closePanel();
    }

    function setPanel(next, trigger) {
      if (next === 'settings') settingsMenu.reset();
      panel = next;
      focusedToggle = trigger;
      render();
      const destination = role(next === 'settings' ? 'settings-panel' : 'episodes-panel');
      const focus = next === 'settings' ? destination.querySelector('[data-action="panel-close"]') :
        destination.querySelector('[aria-current="true"], [data-action="panel-close"]');
      focus?.focus();
    }

    function closePanel(restore = false) {
      if (!panel) return;
      panel = '';
      if (restore) focusedToggle?.focus();
      focusedToggle = null;
      showControls();
    }

    function updateSkip() {
      const elapsed = Number(media?.currentTime);
      currentSkip = mediaReady() && Array.isArray(context.ranges) ?
        context.ranges.find(range => elapsed >= range.start && elapsed < range.end - .2 && range.end <= media.duration + 1) : null;
      const button = action('skip');
      const cancel = action('cancel-skip');
      const countdown = role('skip-countdown');
      if (!currentSkip || native || blocked || !media || media.ended) {
        stopSkipCount();
        button.hidden = cancel.hidden = countdown.hidden = true;
        return;
      }
      const key = skipKey(currentSkip);
      const enabled = currentSkip.kind === 'ending' ? preferences.outro : preferences.intro;
      if (skipCount && (skipCount.key !== key || !enabled)) stopSkipCount();
      if (!skipCount && !handledSkips.has(key) && enabled && mediaPlaying() && !buffering && !panel) {
        skipCount = {key, left: 5000, last: performance.now()};
        skipInterval = setInterval(tickSkipCount, 125);
      }
      button.hidden = handledSkips.has(key) || Boolean(panel);
      button.textContent = t(currentSkip.kind === 'ending' ? 'Пропустить эндинг' : 'Пропустить опенинг');
      cancel.hidden = countdown.hidden = !skipCount || Boolean(panel);
      if (skipCount) updateSceneCountdown(countdown, skipCount.left, t);
    }

    function skipKey(range) {
      return `${range.kind}|${range.start}|${range.end}`;
    }

    function stopSkipCount() {
      clearInterval(skipInterval);
      skipCount = null;
    }

    function tickSkipCount() {
      if (!skipCount || !currentSkip) return;
      const now = performance.now();
      if (mediaPlaying() && !buffering && !panel && !dragging && !scrubbingGesture) {
        skipCount.left -= Math.min(275, now - skipCount.last);
      }
      skipCount.last = now;
      if (skipCount.left <= 0) decideSkip(true);
      else updateSceneCountdown(role('skip-countdown'), skipCount.left, t);
    }

    function decideSkip(skip, manual = false) {
      if (!currentSkip) return;
      handledSkips.add(skipKey(currentSkip));
      const target = currentSkip.end;
      const following = manual && currentSkip.kind === 'ending' && media.duration - target < 1 ? nextEntry(1) : null;
      stopSkipCount();
      if (skip && following) pickEpisode(following.number, true);
      else if (skip) seekTo(target);
      updateSkip();
    }

    function updateTime() {
      const ready = mediaReady();
      seek.disabled = action('back').disabled = action('forward').disabled = !ready;
      seek.max = ready ? String(media.duration) : '0';
      if (!dragging) seek.value = ready ? String(media.currentTime) : '0';
      const current = formatTime(dragging ? Number(seek.value) : media?.currentTime);
      const end = ready && preferences.remaining
        ? '−' + formatTime(media.duration - Number(seek.value)) : formatTime(media?.duration);
      const readout = `${current} / ${end}`;
      if (role('time').textContent !== readout) role('time').textContent = readout;
      role('time').title = t(preferences.remaining ? 'Показать длительность' : 'Показать оставшееся время');
      seek.setAttribute('aria-valuetext', current);
      const length = ready ? media.duration : 1;
      const point = ready ? Number(seek.value) / length : 0;
      let cache = 0;
      if (ready) {
        for (let index = 0; index < media.buffered.length; index += 1) {
          if (media.buffered.start(index) <= media.currentTime + .5 && media.buffered.end(index) >= media.currentTime) {
            cache = media.buffered.end(index) / length;
            break;
          }
        }
      }
      seek.style.setProperty('--played', `${Math.max(0, Math.min(1, point)) * 100}%`);
      seek.style.setProperty('--buffered', `${Math.max(0, Math.min(1, cache)) * 100}%`);
      const bar = role('buffer');
      if (bar) bar.style.width = `${Math.max(0, Math.min(1, cache)) * 100}%`;
      const played = role('played');
      if (played) played.style.width = `${Math.max(0, Math.min(1, point)) * 100}%`;
      updateSkip();
    }

    function supportsPip() {
      return Boolean(media && !media.disablePictureInPicture && (document.pictureInPictureEnabled && typeof media.requestPictureInPicture === 'function' ||
        media.webkitSupportsPresentationMode?.('picture-in-picture')));
    }

    async function togglePip() {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else if (supportsPip() && typeof media.requestPictureInPicture === 'function' && document.pictureInPictureEnabled) await media.requestPictureInPicture();
        else if (media.webkitSupportsPresentationMode?.('picture-in-picture')) {
          media.webkitSetPresentationMode(media.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
        }
      } catch {
        showControls();
      }
    }

    function render() {
      const available = Boolean(splash || media || pending || startupError);
      const active = activeMedia();
      const playing = mediaPlaying();
      const custom = available && !native && !blocked;
      const toolbar = custom && (controlsShown || !playing || Boolean(panel));
      const failed = custom && Boolean(startupError || media?.error);
      const next = nextEntry(1);
      const finished = custom && Boolean(media?.ended) && !endCardDismissed && !panel && !failed &&
        (!preferences.autoplay || !next);
      document.documentElement.toggleAttribute('data-yani-controls', custom);
      if (custom) document.documentElement.dataset.yaniSize = preferences.size;
      else delete document.documentElement.dataset.yaniSize;
      host.toggleAttribute('data-start', custom && !active);
      host.toggleAttribute('data-playing', playing);
      host.toggleAttribute('data-idle', custom && playing && !toolbar);
      host.toggleAttribute('data-docked', custom && !failed && !finished);
      host.toggleAttribute('data-buffering', buffering);
      role('region').hidden = !blocked;
      showTop(toolbar || native, custom);
      role('episode').hidden = native || !context.episode;
      role('context').hidden = native || !context.title;
      action('restore').hidden = !native;
      action('light').hidden = native;
      role('center').hidden = !custom || playing || Boolean(panel) || failed || finished;
      showDock(toolbar && !failed && !finished, custom);
      showSettings(custom && panel === 'settings', custom);
      showEpisodes(custom && panel === 'episodes', custom);
      action('settings').hidden = native;
      action('episodes').hidden = native || currentEntries().length === 0;
      action('settings').setAttribute('aria-expanded', String(panel === 'settings'));
      action('episodes').setAttribute('aria-expanded', String(panel === 'episodes'));
      action('show').hidden = !custom || !playing || controlsShown;
      action('play').disabled = pending && !active;
      const savedTime = bookmarkedTime();
      const startAgain = !playedSinceStart && !pending && (savedTime >= 3 || context.position?.done);
      const resume = !playedSinceStart && !pending && savedTime >= 3;
      action('play').textContent = t(pending && !active ? 'Запуск…' :
        media?.ended || !playedSinceStart && context.position?.done ? 'Смотреть ещё раз' :
          resume || active && media.currentTime > 1 ? 'Продолжить' : 'Смотреть');
      role('resume-note').hidden = !resume;
      if (resume) role('resume-note').textContent = t('Остановились на {time}', {time:formatTime(savedTime)});
      action('restart').hidden = !startAgain || Boolean(context.position?.done);
      role('end-card').hidden = !finished;
      role('end-title').textContent = t(next ? 'Серия закончилась' : 'Последняя серия закончилась');
      action('end-next').hidden = !next;
      action('first').hidden = Boolean(next) || !firstEntry() || firstEntry().current;
      role('status').hidden = !pending || active;
      role('status').textContent = pending && !active ? t('Подключаем видео') : '';
      role('loading').hidden = !custom || !buffering || !playing || Boolean(panel) || failed;
      role('error').hidden = !failed;
      if (failed) role('error-text').textContent = t(media?.error?.code === 2 ?
        'Не удалось загрузить видеопоток.' : 'Видео не запустилось.');
      action('toggle').classList.toggle('is-playing', playing);
      action('toggle').setAttribute('aria-label', t(playing ? 'Пауза' : 'Воспроизвести'));
      const muted = media ? media.muted || media.volume === 0 : preferences.mute || preferences.volume === 0;
      action('mute').classList.toggle('is-muted', muted);
      action('mute').setAttribute('aria-pressed', String(muted));
      action('mute').setAttribute('aria-label', t(muted ? 'Включить звук' : 'Выключить звук'));
      if (root.activeElement !== volume) volume.value = String(media ? media.volume : preferences.volume);
      if (media && [...speed.options].some(option => Number(option.value) === media.playbackRate)) {
        speed.value = String(media.playbackRate);
      }
      action('pip').hidden = !supportsPip();
      action('pip').setAttribute('aria-pressed', String(Boolean(media && (media === document.pictureInPictureElement ||
        media.webkitPresentationMode === 'picture-in-picture'))));
      action('fullscreen').setAttribute('aria-pressed', String(isFullscreen()));
      action('fullscreen').setAttribute('aria-label', t(isFullscreen() ? 'Выйти из полного экрана' : 'Полный экран'));
      action('fullscreen').title = action('fullscreen').getAttribute('aria-label');
      role('gesture-surface').hidden = !canGesture();
      action('back').textContent = `−${preferences.seek}`;
      action('forward').textContent = `+${preferences.seek}`;
      action('back').setAttribute('aria-label', t('Назад на {n} секунд', {n:preferences.seek}));
      action('forward').setAttribute('aria-label', t('Вперёд на {n} секунд', {n:preferences.seek}));
      action('back').title = action('back').getAttribute('aria-label');
      action('forward').title = action('forward').getAttribute('aria-label');
      updateTime();
      mediaControls.sync();
      updateEpisodes();
      if (panel === 'settings') settingsMenu.sync();
    }

    function scheduleHide() {
      clearTimeout(hideTimer);
      if (mediaPlaying()) {
        hideTimer = setTimeout(() => {
          if (panel || dragging || scrubbingGesture || root.activeElement?.matches(':focus-visible')) return;
          controlsShown = false;
          render();
        }, 2400);
      }
    }
    function showControls() {
      controlsShown = true;
      render();
      scheduleHide();
    }

    function onMedia(event) {
      if (event.type === 'timeupdate' || event.type === 'progress') {
        updateTime();
        if (event.type === 'timeupdate') reportProgress();
        return;
      }
      if (event.type === 'waiting' || event.type === 'stalled') {
        clearTimeout(bufferTimer);
        bufferTimer = setTimeout(() => {
          buffering = mediaPlaying() && (event.type === 'waiting' || media.readyState < 3);
          render();
        }, 350);
        return;
      }
      if (['canplay', 'playing', 'pause', 'ended', 'error', 'emptied'].includes(event.type)) {
        buffering = false;
        clearTimeout(bufferTimer);
      }
      if (event.type === 'playing') {
        pending = false;
        startupError = false;
        playedSinceStart = true;
        clearTimeout(pendingTimer);
        if (!mediaConfigured) {
          mediaConfigured = true;
          media.volume = preferences.volume;
          media.muted = preferences.mute;
          media.playbackRate = preferences.speed;
          const position = bookmarkedTime();
          if (restartRequested || context.restart || context.position?.done) seekTo(0);
          else if (position >= 3 && (context.recovery || media.currentTime < 2)) seekTo(position);
          restartRequested = false;
        }
      }
      if (event.type === 'pause' || event.type === 'ended' || event.type === 'seeked') reportProgress(true);
      if (event.type === 'error' && media?.error?.code === 2 && playedSinceStart && !failureReported &&
        mediaReady() && media.currentTime >= 3 && !native) {
        failureReported = true;
        reportProgress(true, 'recover');
      }
      if (event.type === 'ended') {
        endCardDismissed = false;
        if (!media.loop) notify('ended');
      }
      if (['play', 'pause', 'playing', 'ended', 'error'].includes(event.type)) showControls();
      else render();
    }

    function togglePlay(automatic = false) {
      if (activeMedia()) {
        if (media.paused || media.ended) media.play().catch(() => {
          pending = false;
          showControls();
        });
        else if (!automatic) media.pause();
      } else if (splash?.isConnected && !pending) {
        pending = true;
        startupError = false;
        splash.click();
        if (!automatic && preferences.fullscreen && !isFullscreen()) void fullscreen();
        render();
        clearTimeout(pendingTimer);
        pendingTimer = setTimeout(() => {
          pending = false;
          if (!splash?.isConnected && !activeMedia() && !document.querySelector('.creative-player.active')) {
            startupError = true;
          }
          render();
        }, automatic ? 2200 : timeout);
      }
    }

    function tryAutoStart() {
      if (!context.autoStart || blocked || native || autoplayAttempted || !(splash || activeMedia())) return;
      autoplayAttempted = true;
      setTimeout(() => {
        if (host.isConnected && !mediaPlaying() && !pending) togglePlay(true);
      }, 180);
    }

    function seekTo(time) {
      if (mediaReady()) media.currentTime = Math.min(media.duration, Math.max(0, time));
    }

    function canGesture() {
      return !native && !blocked && !panel && !pending && !startupError && !media?.error && !media?.ended &&
        mediaReady() && !document.querySelector('.creative-player.active');
    }

    function gesturePreview(target, delta, active) {
      scrubbingGesture = active;
      const display = role('gesture-preview');
      display.hidden = !active || !canGesture();
      if (active) {
        const offset = Math.round(delta);
        const offsetLabel = offset ? '  ' + t('{n} с', {n:(offset < 0 ? '−' : '+') + Math.abs(offset)}) : '';
        role('gesture-label').textContent = formatTime(target) + offsetLabel;
      }
      showControls();
    }

    function seekHint(time) {
      const hint = role('seek-hint');
      if (!mediaReady() || !Number.isFinite(time)) {
        hint.hidden = true;
        return;
      }
      const position = Math.min(media.duration, Math.max(0, time));
      hint.textContent = formatTime(position);
      hint.style.setProperty('--seek-peek', `${position / media.duration * 100}%`);
      hint.hidden = false;
    }

    function focusEpisodeWithKey(event) {
      if (panel !== 'episodes' || !/^(?:Arrow(?:Left|Right|Up|Down)|Home|End)$/.test(event.key)) return false;
      const target = event.composedPath()[0];
      const list = role('episode-list');
      if (!(target instanceof Element) || !list.contains(target)) return false;
      const buttons = Array.from(list.querySelectorAll('button'));
      const index = buttons.indexOf(target.closest('button'));
      if (index < 0) return false;
      const columns = getComputedStyle(list).gridTemplateColumns.split(/\s+/).length || 1;
      const movement = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns};
      const targetIndex = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : index + movement[event.key];
      buttons[Math.max(0, Math.min(buttons.length - 1, targetIndex))]?.focus();
      return true;
    }

    function restartPlayback() {
      endCardDismissed = true;
      if (activeMedia()) {
        seekTo(0);
        if (!mediaPlaying()) togglePlay();
      } else {
        restartRequested = true;
        togglePlay();
      }
      showControls();
    }

    function isFullscreen() {
      return Boolean(context.siteFullscreen || document.fullscreenElement);
    }

    function fullscreen() {
      if (screenTimer) return;
      if (document.fullscreenElement || typeof context.siteFullscreen !== 'boolean') return localFullscreen();
      const enter = !context.siteFullscreen;
      const request = ++screenRequest;
      screenTimer = setTimeout(() => {
        screenTimer = null;
        if (enter && !isFullscreen()) void localFullscreen();
      }, 1100);
      notify('fullscreen-request', {enter, request});
    }

    function onParentFullscreen(message) {
      context.siteFullscreen = Boolean(message.active);
      if (screenTimer && message.request === screenRequest) {
        clearTimeout(screenTimer);
        screenTimer = null;
        if (!message.accepted && !isFullscreen()) void localFullscreen();
      }
      showControls();
    }

    async function localFullscreen() {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch {
        document.querySelector('#player .main-player .fp-fullscreen')?.click();
      }
      showControls();
    }

    function toggleMute() {
      if (!media) return;
      if (media.muted || media.volume === 0) {
        if (media.volume === 0) media.volume = preferences.volume || .6;
        media.muted = false;
      } else {
        media.muted = true;
      }
      savePreferences({mute: media.muted, volume: media.volume});
    }

    function setVolume(value) {
      const next = Math.max(0, Math.min(1, value));
      if (media) {
        media.volume = next;
        media.muted = false;
      }
      savePreferences({volume: next, mute: false});
    }

    function setSpeed(rate) {
      if (!speeds.has(rate)) return;
      if (media) media.playbackRate = rate;
      speed.value = String(rate);
      savePreferences({speed: rate});
    }

    function stepSpeed(up) {
      const rates = Array.from(speeds);
      const index = rates.indexOf(preferences.speed);
      setSpeed(rates[Math.max(0, Math.min(rates.length - 1, index + (up ? 1 : -1)))]);
    }

    function closeTrailer() {
      if (!trailerFrame) return;
      trailerFrame.remove();
      trailerFrame = null;
      role('region').classList.remove('embedded');
      role('region-copy').hidden = false;
      role('region-actions').hidden = false;
      role('trailer-bar').hidden = true;
      action('trailer').focus();
    }

    function openTrailer() {
      if (trailerFrame || !youtubeId) return;
      trailerFrame = document.createElement('iframe');
      trailerFrame.dataset.role = 'trailer-frame';
      trailerFrame.title = t('Трейлер аниме на YouTube');
      trailerFrame.referrerPolicy = 'strict-origin-when-cross-origin';
      trailerFrame.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
      trailerFrame.allowFullscreen = true;
      trailerFrame.src = `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&playsinline=1`;
      role('region').classList.add('embedded');
      role('region-copy').hidden = true;
      role('region-actions').hidden = true;
      role('trailer-bar').hidden = false;
      role('region').append(trailerFrame);
      action('close-trailer').focus();
    }

    root.addEventListener('click', event => {
      const control = event.target instanceof Element && event.target.closest('button[data-action]');
      if (!control) return;
      switch (control.dataset.action) {
        case 'play': case 'toggle': togglePlay(); break;
        case 'restart': case 'replay': restartPlayback(); break;
        case 'time-mode': savePreferences({remaining: !preferences.remaining}); updateTime(); break;
        case 'back': seekTo((media?.currentTime || 0) - preferences.seek); break;
        case 'forward': seekTo((media?.currentTime || 0) + preferences.seek); break;
        case 'skip': decideSkip(true, true); break;
        case 'cancel-skip': decideSkip(false); break;
        case 'prev': pickEpisode(nextEntry(-1)?.number); break;
        case 'next': case 'end-next': pickEpisode(nextEntry(1)?.number); break;
        case 'first': pickEpisode(firstEntry()?.number, true); break;
        case 'end-close':
          endCardDismissed = true;
          if (isFullscreen()) void fullscreen();
          break;
        case 'select-episode': pickEpisode(control.dataset.episode); break;
        case 'episode-order': savePreferences({reverse: !preferences.reverse}); break;
        case 'settings': case 'episodes':
          if (panel === control.dataset.action) closePanel(true);
          else setPanel(control.dataset.action, control);
          break;
        case 'panel-close': closePanel(true); break;
        case 'mute': toggleMute(); break;
        case 'pip': void togglePip(); break;
        case 'fullscreen': void fullscreen(); break;
        case 'light': notify('light'); break;
        case 'native':
          closePanel();
          native = true;
          render();
          action('restore').focus();
          break;
        case 'restore':
          native = false;
          render();
          action('settings').focus();
          break;
        case 'retry': case 'reload': location.reload(); break;
        case 'trailer': openTrailer(); break;
        case 'close-trailer': closeTrailer(); break;
      }
      showControls();
    });
    document.addEventListener('pointerdown', event => {
      if (event.target !== host && !native && !blocked && activeMedia() && !controlsShown) showControls();
    }, {capture: true, passive: true});
    document.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || native || blocked || !mediaPlaying()) return;
      if (controlsShown) scheduleHide();
      else showControls();
    }, {passive: true});
    root.addEventListener('focusout', () => { if (!panel && mediaPlaying()) scheduleHide(); });
    document.addEventListener('keydown', event => {
      if (focusEpisodeWithKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.key === 'Escape' && (panel || trailerFrame)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (trailerFrame) closeTrailer();
        else if (panel !== 'settings' || !settingsMenu.back()) closePanel(true);
        return;
      }
      if (native || blocked || panel || (!media && !splash) || event.ctrlKey || event.altKey ||
        event.metaKey || event.defaultPrevented) return;
      const target = event.composedPath()[0];
      if (target instanceof Element && (target.matches('input, select, textarea, [contenteditable]') ||
        event.key === ' ' && target.matches('button, a'))) return;
      let key = /^(?:KeyK|KeyM|KeyF|KeyP|KeyC|KeyL)$/.test(event.code) ? event.code.slice(-1).toLowerCase() : event.key.toLowerCase();
      if (event.shiftKey) {
        if (event.code === 'Period' || key === '>') key = '>';
        else if (event.code === 'Comma' || key === '<') key = '<';
        else return;
      }
      const shortcuts = {
        ' ': () => togglePlay(),
        k: () => togglePlay(),
        arrowleft: () => seekTo((media?.currentTime || 0) - preferences.seek),
        arrowright: () => seekTo((media?.currentTime || 0) + preferences.seek),
        arrowup: () => setVolume((media?.volume ?? preferences.volume) + .1),
        arrowdown: () => setVolume((media?.volume ?? preferences.volume) - .1),
        '<': () => stepSpeed(false),
        '>': () => stepSpeed(true),
        m: toggleMute,
        c: mediaControls.toggleCaptions,
        l: mediaControls.toggleLoop,
        p: togglePip,
        f: fullscreen
      };
      if (/^[0-9]$/.test(key) && mediaReady()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) seekTo(media.duration * Number(key) / 10);
        showControls();
        return;
      }
      if (!Object.hasOwn(shortcuts, key)) return;
      if (key === 'p' && !supportsPip()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat || key.startsWith('arrow')) void shortcuts[key]();
      showControls();
    }, {capture: true});

    let scrubbedMedia;
    function finishScrub() {
      dragging = false;
      seekHint(NaN);
      const original = scrubbedMedia;
      scrubbedMedia = null;
      if (original && original === media && original.isConnected && !original.ended) {
        original.play().catch(showControls);
      }
      showControls();
    }
    seek.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !mediaReady()) return;
      dragging = true;
      if (mediaPlaying()) {
        scrubbedMedia = media;
        media.pause();
      }
    });
    seek.addEventListener('input', () => {
      dragging = true;
      updateTime();
      seekHint(Number(seek.value));
    });
    seek.addEventListener('change', () => {
      seekTo(Number(seek.value));
      finishScrub();
    });
    seek.addEventListener('pointerup', () => {
      if (dragging) {
        seekTo(Number(seek.value));
        finishScrub();
      }
    });
    seek.addEventListener('pointercancel', finishScrub);
    seek.addEventListener('pointermove', event => {
      if (!mediaReady() || dragging) return;
      const rect = seek.getBoundingClientRect();
      if (rect.width) seekHint((event.clientX - rect.left) / rect.width * media.duration);
    });
    seek.addEventListener('pointerleave', () => {
      if (!dragging) seekHint(NaN);
    });
    speed.addEventListener('change', () => {
      setSpeed(Number(speed.value));
      showControls();
    });
    volume.addEventListener('input', () => {
      if (media) {
        media.volume = Number(volume.value);
        media.muted = false;
      }
    });
    volume.addEventListener('change', () => {
      savePreferences({volume: Number(volume.value), mute: false});
      showControls();
    });
    action('release')?.addEventListener('change', event => {
      const release = event.target.value;
      if (!context.releases?.includes(release) || release === context.release) return;
      const position = media ? {time:media.currentTime, length:media.duration, done:media.ended} : null;
      notify('select-release', {release, position:validProgress(position) ? position : null, play:mediaPlaying()});
    });
    action('season')?.addEventListener('change', event => {
      const season = event.target.value;
      if (context.seasons?.some(item => item.value === season && !item.selected)) {
        notify('select-season', {season, play:mediaPlaying()});
      }
    });
    action('autoplay').addEventListener('change', event => savePreferences({autoplay: event.target.checked}));
    action('language').addEventListener('change', event => {
      const language = event.currentTarget.value;
      if (!['ru', 'en', 'auto'].includes(language)) return;
      savePreferences({language});
      setContext(context);
    });
    addEventListener('languagechange', () => {
      if (preferences.language === 'auto' && host.isConnected) setContext(context);
    });
    action('auto-fullscreen').addEventListener('change', event => savePreferences({fullscreen: event.target.checked}));
    action('auto-intro').addEventListener('change', event => {
      savePreferences({intro: event.target.checked});
      updateSkip();
    });
    action('auto-outro').addEventListener('change', event => {
      savePreferences({outro: event.target.checked});
      updateSkip();
    });
    action('size').addEventListener('change', event => {
      if (pictureSizes.has(event.target.value)) savePreferences({size: event.target.value});
      render();
    });
    action('seek-step').addEventListener('change', event => {
      const step = Number(event.target.value);
      if (seekSteps.has(step)) savePreferences({seek: step});
      render();
    });
    action('episode-search').addEventListener('input', event => {
      episodeFilter = event.target.value.trim().toLowerCase();
      updateEpisodes();
    });
    document.addEventListener('fullscreenchange', showControls);
    installPlayerGestures(host, {
      canUse: canGesture,
      controlsVisible: () => controlsShown || !mediaPlaying(),
      playing: mediaPlaying,
      reveal: showControls,
      toggle: () => togglePlay(),
      fullscreen,
      mediaState: () => mediaReady() ? {time: media.currentTime, duration: media.duration} : null,
      seek: seekTo,
      preview: gesturePreview
    });
    setContext(context);

    function updateTrailerStatus() {
      role('trailer-status').textContent = t(youtubeId ? 'Можно посмотреть трейлер сезона.' : 'Трейлер на YouTube не найден.');
    }

    return {
      setLight,
      setContext,
      onParentFullscreen,
      setTrailer(id) {
        youtubeId = /^[\w-]{11}$/.test(id || '') ? id : null;
        updateTrailerStatus();
        action('trailer').hidden = role('trailer-link').hidden = !youtubeId;
        if (youtubeId) {
          const href = `https://www.youtube.com/watch?v=${youtubeId}`;
          role('trailer-link').href = role('trailer-link-alt').href = href;
        }
      },
      refresh(next) {
        splash = next.splash;
        blocked = next.blocked;
        if (media !== next.video) {
          for (const name of mediaEvents) media?.removeEventListener(name, onMedia);
          media = next.video;
          mediaControls.attach(media);
          dragging = false;
          mediaConfigured = false;
          endCardDismissed = false;
          stopSkipCount();
          for (const name of mediaEvents) media?.addEventListener(name, onMedia);
        }
        if (blocked && !requestedTrailer) {
          requestedTrailer = true;
          notify('region');
        }
        render();
        tryAutoStart();
      }
    };
  }


function resolvePlayerLanguage(preference, languages = navigator.languages?.length ? navigator.languages : [navigator.language]) {
  if (preference === 'ru' || preference === 'en') return preference;
  for (const tag of languages) {
    const language = String(tag).toLowerCase().split('-')[0];
    if (language === 'ru' || language === 'en') return language;
  }
  return 'en';
}

function createPlayerI18n(root) {
  // Russian is the source language. Only strings owned by Yani appear in this dictionary.
  const english = {
    'Управление': 'Show controls', 'Выбор выпуска': 'Season, episode and audio version',
    'Сезон': 'Season', 'Выбрать серию': 'Choose an episode', 'Серии': 'Episodes',
    'Версия озвучки': 'Audio version', 'Настройки': 'Settings', 'Мой плеер': 'Back to Yani Player',
    '▶ Смотреть': '▶ Play', 'Смотреть': 'Play', 'С начала': 'Start over',
    'Загружаем видео': 'Loading video', 'Воспроизведение / пауза (K)': 'Play / pause (K)',
    'Воспроизвести': 'Play', 'Позиция видео': 'Playback position',
    'Длительность или остаток времени': 'Duration or remaining time', 'Переключить показ времени': 'Toggle time display',
    'Предыдущая серия': 'Previous episode', 'Предыдущая': 'Previous', 'Следующая серия': 'Next episode',
    'Следующая': 'Next', 'Звук (M)': 'Mute / unmute (M)', 'Выключить звук': 'Mute', 'Звук': 'Sound',
    'Громкость': 'Volume', 'Субтитры (C)': 'Toggle subtitles (C)', 'Субтитры': 'Subtitles',
    'Картинка в картинке (P)': 'Picture-in-picture (P)', 'Картинка в картинке': 'Picture-in-picture',
    'Полный экран': 'Fullscreen', 'Пропустить опенинг': 'Skip opening', 'Таймер пропуска': 'Skip countdown',
    'Продолжить просмотр': 'Keep watching', 'Настройки плеера': 'Player settings', 'Назад': 'Back',
    'Закрыть настройки': 'Close settings', 'Закрыть': 'Close', 'Качество': 'Quality',
    'Скорость': 'Speed', 'Аудиодорожка': 'Audio track', 'Масштаб': 'Zoom', 'Дополнительно': 'Advanced',
    'Оформление субтитров': 'Subtitle appearance', 'Качество видео': 'Video quality',
    'Скорость воспроизведения': 'Playback speed', 'Размер текста': 'Text size', 'Цвет текста': 'Text color',
    'Непрозрачность текста': 'Text opacity', 'Цвет фона': 'Background color',
    'Непрозрачность фона': 'Background opacity', 'Контур': 'Outline', 'Толщина букв': 'Font weight',
    'Сбросить оформление': 'Reset appearance', 'Увеличение кадра': 'Video zoom', 'Уменьшить масштаб': 'Zoom out',
    'Сбросить масштаб': 'Reset zoom', 'Сбросить масштаб до 100%': 'Reset zoom to 100%',
    'Увеличить масштаб': 'Zoom in', 'Размер кадра': 'Video fit', 'Вписать': 'Fit', 'Обрезать края': 'Crop to fill',
    'Растянуть': 'Stretch', 'Громкость видео': 'Video volume', 'Шаг перемотки': 'Seek interval',
    '5 секунд': '5 seconds', '10 секунд': '10 seconds', '15 секунд': '15 seconds', '30 секунд': '30 seconds',
    'Перемотка': 'Seek', 'Назад на 10 секунд': 'Back 10 seconds', 'Вперёд на 10 секунд': 'Forward 10 seconds',
    'Повтор серии': 'Loop episode', 'Пропускать опенинг': 'Skip openings', 'Пропускать эндинг': 'Skip endings',
    'Автозапуск серий': 'Autoplay next episode', 'Полный экран при запуске': 'Start in fullscreen',
    'Свет': 'Lights', 'Кнопки Kodik': 'Kodik controls', 'Горячие клавиши': 'Keyboard shortcuts',
    'Пробел / K': 'Space / K', 'Пуск и пауза': 'Play / pause', 'Позиция в серии': 'Jump to a position',
    'Звук / субтитры': 'Mute / subtitles', 'Полный экран / PiP': 'Fullscreen / PiP',
    'Сведения для отчёта об ошибке': 'Diagnostics', 'Скопировать сведения': 'Copy details',
    'Закрыть серии': 'Close episode list', 'Найти серию': 'Find an episode', 'Сменить порядок серий': 'Reverse episode order',
    'Серии не найдены': 'No matching episodes', 'Серия окончена': 'Episode finished',
    'Повторить серию': 'Replay episode', 'С первой серии': 'Play from episode one', 'К плееру': 'Back to player',
    'Видео не загрузилось': 'Video failed to load', 'Попробуй открыть серию ещё раз.': 'Try opening the episode again.',
    'Повторить': 'Try again', 'Серия недоступна в этом регионе': 'This episode is unavailable in your region',
    'Ищем трейлер для этого тайтла…': 'Looking for a trailer…', 'Смотреть трейлер': 'Watch trailer',
    'К серии': 'Back to episode', 'Трейлер': 'Trailer', 'Язык интерфейса': 'Interface language',
    'Как в браузере': 'Browser language', 'Включить свет': 'Turn the lights on',
    'Приглушить свет вокруг видео': 'Dim the page around the video',
    'Сезон {n}': 'Season {n}', 'Серия {n}': 'Episode {n}', 'Серия {n}, просмотренная': 'Episode {n}, watched',
    'Серия {n}, продолжить с {time}': 'Episode {n}, resume at {time}', 'Последние сначала': 'Newest first',
    'Первые сначала': 'Oldest first', 'Пропустить эндинг': 'Skip ending', 'Показать длительность': 'Show duration',
    'Показать оставшееся время': 'Show remaining time', 'Запуск…': 'Starting…', 'Смотреть ещё раз': 'Watch again',
    'Продолжить': 'Resume', 'Остановились на {time}': 'Resume from {time}', 'Серия закончилась': 'Episode finished',
    'Последняя серия закончилась': 'Final episode finished', 'Подключаем видео': 'Connecting to the video',
    'Не удалось загрузить видеопоток.': 'The video stream could not be loaded.', 'Видео не запустилось.': 'The video could not start.',
    'Пауза': 'Pause', 'Включить звук': 'Unmute', 'Выйти из полного экрана': 'Exit fullscreen',
    'Назад на {n} секунд': 'Back {n} seconds', 'Вперёд на {n} секунд': 'Forward {n} seconds',
    '{n} с': '{n}s', 'Через {n} с': 'In {n}s', 'Трейлер аниме на YouTube': 'Anime trailer on YouTube',
    'Можно посмотреть трейлер сезона.': 'You can watch the trailer for this season.',
    'Трейлер на YouTube не найден.': 'No YouTube trailer was found.',
    'Белый': 'White', 'Чёрный': 'Black', 'Жёлтый': 'Yellow', 'Зелёный': 'Green', 'Голубой': 'Cyan',
    'Синий': 'Blue', 'Пурпурный': 'Magenta', 'Красный': 'Red', 'Без контура': 'None', 'С тенью': 'Shadow',
    'Приподнятый': 'Raised', 'Границы': 'Outline', 'Обычный': 'Normal', 'Жирный': 'Bold', 'Выкл.': 'Off',
    'Дорожка {n}': 'Track {n}', 'Субтитры {n}': 'Subtitles {n}', 'Авто': 'Auto', '{n} кбит/с': '{n} kbps',
    'Выключить субтитры': 'Turn subtitles off', 'Включить субтитры': 'Turn subtitles on',
    'Ошибка {n}': 'Error {n}', 'Видео ещё не загружено': 'Video not loaded', 'Воспроизведение': 'Playing',
    'Состояние: {state}': 'Status: {state}', 'Готовность видео: {n} / 4': 'Ready state: {n} / 4',
    'Кадр: {width} × {height}': 'Frame: {width} × {height}', 'Позиция: {n} с': 'Position: {n}s',
    'Скорость: {rate}×': 'Speed: {rate}×', 'Полный экран: {state}': 'Fullscreen: {state}', 'да': 'yes', 'нет': 'no',
    'Сведения скопированы': 'Details copied', 'Сведения для копирования': 'Details to copy',
    'Выделите и скопируйте текст выше': 'Select and copy the text above'
  };
  let language;
  const translate = (message, values) => {
    const text = language === 'en' && Object.hasOwn(english, message) ? english[message] : message;
    return values ? text.replace(/\{(\w+)\}/g, (_, key) => String(values[key])) : text;
  };

  // Bind the original, static shell once, before the site supplies any catalog or track labels.
  const bindings = [];
  for (const el of root.querySelectorAll('*:not(style)')) {
    for (const attr of ['aria-label', 'title', 'placeholder']) {
      const source = el.getAttribute(attr);
      if (Object.hasOwn(english, source)) bindings.push(() => el.setAttribute(attr, translate(source)));
    }
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const source = node.data;
      if (Object.hasOwn(english, source)) bindings.push(() => { node.data = translate(source); });
    }
  }
  const speeds = root.querySelector('[data-action="speed"]');
  return {
    t: translate,
    setLanguage(preference) {
      const next = resolvePlayerLanguage(preference);
      if (next === language) return false;
      language = next;
      root.host.lang = next;
      for (const apply of bindings) apply();
      const numbers = new Intl.NumberFormat(next);
      for (const option of speeds.options) option.textContent = numbers.format(Number(option.value)) + '×';
      return true;
    }
  };
}

function layerVisibility(element) {
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  let visible;
  let timeout;
  function finish() {
    if (!visible) element.hidden = true;
    clearTimeout(timeout);
  }
  element.addEventListener('transitionend', event => {
    if (event.target === element && event.propertyName === 'opacity' && !visible) finish();
  });
  return function setVisible(next, animate) {
    if (visible === next) return;
    const transition = visible !== undefined && animate && !reduced.matches;
    visible = next;
    clearTimeout(timeout);
    element.inert = !next;
    if (next) {
      if (element.hidden) {
        element.hidden = false;
        // Establish the transparent starting frame when returning from display:none.
        if (transition) void element.offsetWidth;
      }
      element.removeAttribute('data-faded');
    } else {
      element.setAttribute('data-faded', '');
      // Firefox can suppress transitionend when the document becomes inactive.
      if (transition && !element.hidden) timeout = setTimeout(finish, 220);
      else finish();
    }
  };
}

function playerMarkup() {
  const sections = {
    quality: 'Качество', speed: 'Скорость', zoom: 'Масштаб', audio: 'Аудиодорожка',
    captions: 'Субтитры', appearance: 'Оформление субтитров', advanced: 'Дополнительно'
  };
  const settingLink = (name, field = '') => `<button type="button" class="menu-link" data-settings-open="${name}"
    ${field ? `data-role="${field}" hidden` : ''}><span>${sections[name]}</span><span class="menu-value" data-value-for="${name}"></span></button>`;
  const choices = (name, label, options = '') => `<div class="select-source" aria-hidden="true">
    <select tabindex="-1" data-action="${name}" aria-label="${label}">${options}</select></div>
    <div class="choices" role="group" aria-label="${label}" data-options-for="${name}"></div>`;
  const styleField = (name, label) => `<label class="setting"><span>${label}</span>
    <select class="menu" data-action="caption-${name}" aria-label="${label}"></select></label>`;
  return `<style>
    :host {
      --ink:#fff;
      --muted:#c8cdd3;
      --line:#48505a;
      --panel:#23282f;
      --panel-hover:#343e49;
      --accent:#00b2ff;
      --meter:#00b2ff;
      --focus:#9ee3ff;
      --control:32px;
      --gap:2px;
      --edge-l:max(12px,env(safe-area-inset-left));
      --edge-r:max(12px,env(safe-area-inset-right));
      --dock-bottom:max(8px,env(safe-area-inset-bottom));
      --chevron:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 6'%3E%3Cpath fill='none' stroke='%23e4e3ed' stroke-width='1.5' d='m1 1 4 4 4-4'/%3E%3C/svg%3E");
      color-scheme:dark;
      position:fixed;
      inset:0;
      z-index:40;
      color:var(--ink);
      font:500 14px/1.35 Verdana,Arial,sans-serif;
      pointer-events:none;
      isolation:isolate;
    }
    :host([data-start])::before {
      content:"";
      position:absolute;
      inset:0;
      background:linear-gradient(transparent 62%,#02070d38);
    }
    *,*::before,*::after {box-sizing:border-box}
    [hidden] {display:none !important}
    button,select,input {font:inherit;color:inherit}
    button,select,summary,a,input {touch-action:manipulation}
    .gesture-surface {
      position:absolute;
      inset:0;
      pointer-events:auto;
      touch-action:pan-y pinch-zoom;
      user-select:none;
      -webkit-user-select:none;
    }
    :host([data-idle]),:host([data-idle]) .gesture-surface {cursor:none}
    :host([data-idle]) .touch:not(:focus-visible) {opacity:0;pointer-events:none}
    .gesture-preview {
      position:absolute;
      inset:50% auto auto 50%;
      z-index:1;
      transform:translate(-50%,-50%);
      max-width:calc(100% - 20px);
      display:flex;
      align-items:center;
      justify-content:center;
      padding:9px 15px;
      border:1px solid #a5c7dc50;
      border-radius:11px;
      background:#23282ff2;
      color:#f6f3ff;
      box-shadow:0 7px 28px #05061775;
      font-size:14px;
      font-weight:720;
      text-align:center;
      font-variant-numeric:tabular-nums;
      pointer-events:none;
    }
    button {cursor:pointer}
    button:disabled,select:disabled,input:disabled {opacity:.38;cursor:default}
    :is(button,select,summary,a,input):focus-visible {
      outline:2px solid var(--focus);
      outline-offset:2px;
    }
    .surface {
      display:inline-flex;
      align-items:center;
      justify-content:center;
      gap:7px;
      min-height:40px;
      padding:0 13px;
      border:1px solid #ffffff24;
      border-radius:11px;
      color:var(--ink);
      background:#23282f;
      white-space:nowrap;
      pointer-events:auto;
      transition:background .15s,border-color .15s,color .15s;
    }
    .surface:not(:disabled):hover {background:var(--panel-hover);border-color:#00b2ff}
    .surface[aria-pressed="true"],.surface[aria-expanded="true"] {
      color:var(--accent);
      border-color:#00b2ff;
      background:#155c7c;
    }
    .icon-button {
      min-width:42px;
      padding:0 6px;
      font-size:0;
    }
    .icon-button::before {
      content:"";
      width:18px;
      height:18px;
      background:currentColor;
      clip-path:var(--shape,none);
    }
    [data-icon="toggle"] {--shape:polygon(22% 7%,91% 50%,22% 93%)}
    :host([data-playing]) [data-icon="toggle"] {
      --shape:polygon(19% 10%,38% 10%,38% 90%,19% 90%,19% 10%,61% 10%,81% 10%,81% 90%,61% 90%,61% 10%);
    }
    [data-icon="next"]::before,[data-icon="prev"]::before {
      width:12px;height:12px;border:solid currentColor;border-width:2px 2px 0 0;background:none;clip-path:none;transform:rotate(45deg);
    }
    [data-icon="prev"]::before {transform:rotate(-135deg)}
    [data-icon="sound"] {
      position:relative;
      --shape:polygon(4% 37%,26% 37%,52% 15%,52% 85%,26% 63%,4% 63%,4% 37%,63% 31%,76% 31%,84% 50%,76% 69%,63% 69%,72% 50%,63% 31%);
    }
    [data-icon="sound"][aria-pressed="true"]::after {
      content:"";
      position:absolute;
      width:20px;
      height:2px;
      border-radius:2px;
      background:var(--meter);
      box-shadow:0 0 0 1px #23282f;
      transform:rotate(-52deg);
    }
    [data-icon="fullscreen"]::before {
      background:
        linear-gradient(currentColor,currentColor) 0 0/6px 2px,
        linear-gradient(currentColor,currentColor) 0 0/2px 6px,
        linear-gradient(currentColor,currentColor) 100% 0/6px 2px,
        linear-gradient(currentColor,currentColor) 100% 0/2px 6px,
        linear-gradient(currentColor,currentColor) 0 100%/6px 2px,
        linear-gradient(currentColor,currentColor) 0 100%/2px 6px,
        linear-gradient(currentColor,currentColor) 100% 100%/6px 2px,
        linear-gradient(currentColor,currentColor) 100% 100%/2px 6px;
      background-repeat:no-repeat;
    }
    [data-icon="settings"]::before {
      clip-path:none;
      mask:var(--gear) center/20px no-repeat;
      --gear:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' fill-rule='evenodd' d='m10 2-.7 2.4-1.6 1-2.5-.5-2 3.5 1.7 1.9v2.1l-1.7 1.9 2 3.5 2.5-.5 1.6 1L10 21h4l.7-2.7 1.7-1 2.5.5 2-3.5-1.7-1.9v-2.1l1.7-1.9-2-3.5-2.5.5-1.7-1L14 2zm2 5.7a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6'/%3E%3C/svg%3E");
    }
    [data-icon="pip"]::before {
      width:20px;height:15px;border:1.75px solid currentColor;border-radius:3px;
      background:linear-gradient(currentColor,currentColor) right 2px bottom 2px/8px 6px no-repeat;
    }
    [data-icon="cc"]::before {
      content:"CC";width:21px;height:15px;border:1.5px solid currentColor;border-radius:3px;
      background:none;font:750 10px/13px system-ui,sans-serif;letter-spacing:-.03em;
    }
    [data-icon="close"]::before {
      --shape:polygon(16% 8%,50% 42%,84% 8%,92% 16%,58% 50%,92% 84%,84% 92%,50% 58%,16% 92%,8% 84%,42% 50%,8% 16%);
    }
    .top {
      position:absolute;inset:0 0 auto;display:flex;justify-content:space-between;align-items:flex-start;
      gap:10px;padding:max(12px,env(safe-area-inset-top)) var(--edge-r) 24px var(--edge-l);
      background:linear-gradient(#070a11b8,transparent);
    }
    .heading {display:grid;min-width:0;gap:6px}
    .selectors,.top-actions {display:flex;min-width:0;align-items:center;gap:8px}
    .selector {
      display:inline-flex;align-items:center;min-width:0;max-width:100%;height:34px;
      padding:0 27px 0 11px;border:1px solid transparent;border-radius:4px;
      color:#fafafe;background-color:#23282f;font-weight:650;font-size:12px;
      background-image:var(--chevron);background-position:right 8px center;background-size:9px 6px;
      background-repeat:no-repeat;appearance:none;cursor:pointer;pointer-events:auto;
      white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
    }
    .selector:disabled {opacity:1;cursor:default;background-image:none;padding-right:11px}
    .selector option {background:#20232d;color:var(--ink)}
    .selector:hover:not(:disabled),.selector[aria-expanded="true"] {border-color:var(--accent);background-color:#252632}
    .release-selector {max-width:clamp(78px,32vw,225px)}
    .episode-selector {flex:none}
    .episode-selector:has([data-role="episode"]:not([hidden])) .episode-generic {display:none}
    .context {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e3e3ed;font-size:12px;font-weight:550;text-shadow:0 1px 5px #000}
    .start-brand {display:none;color:white;text-shadow:0 1px 6px #000;font-weight:650;font-size:12px}
    @media(min-width:600px) {
      :host([data-start]) .start-brand {display:inline}
      .top:has([data-action="restore"]:not([hidden])) .start-brand {display:none}
    }
    .top-actions {margin-left:auto;flex-shrink:0}
    .top-actions .surface {min-height:var(--control);font-size:12px}
    .top-actions .icon-button {font-size:0;width:var(--control);min-width:var(--control);padding:0}
    :host([data-docked]) .top [data-action="settings"] {
      position:fixed;z-index:1;right:calc(var(--edge-r) + var(--control) + var(--gap));
      bottom:var(--dock-bottom);background:transparent;border-color:transparent;border-radius:5px;
    }
    :host([data-docked]) .top [data-action="settings"]:is(:hover,[aria-expanded="true"]) {background:var(--accent);color:white}
    :host([data-docked]) .top:has(~ .bottom [data-action="pip"]:not([hidden])) [data-action="settings"] {
      right:calc(var(--edge-r) + var(--control) + var(--control) + var(--gap) + var(--gap));
    }
    .center,.loading {
      position:absolute;
      inset:50% auto auto 50%;
      transform:translate(-50%,-50%);
      width:max-content;
      max-width:calc(100% - 24px);
      display:grid;
      gap:8px;
      justify-items:center;
    }
    .center-actions {display:flex;flex-direction:column;align-items:center;gap:8px;position:relative}
    .center-actions [data-action="restart"] {min-height:26px;padding:2px 9px;font-size:12px}
    .launch {
      position:relative;display:grid;place-items:center;min-height:48px;width:48px;padding:0;
      border:0;border-radius:50%;background:#00b2ffe8;color:#fff;
      box-shadow:0 2px 14px #05071361;font-size:0;pointer-events:auto;
    }
    .launch::before {content:"";position:absolute;top:50%;left:50%;transform:translate(-45%,-50%);width:18px;height:18px;background:currentColor;clip-path:polygon(10% 1%,95% 50%,10% 99%)}
    .launch:not(:disabled):hover {background:#009bdf}
    .launch:active {transform:scale(.97)}
    .notice {
      color:#eef0fc;
      font-size:12px;
      text-align:center;
      background:#15182ce8;
      border-radius:9px;
      padding:5px 8px;
    }
    .spinner {
      display:block;
      width:35px;
      height:35px;
      border:3px solid #ffffff40;
      border-top-color:var(--accent);
      border-radius:50%;
      animation:spin .85s linear infinite;
    }
    @keyframes spin {to {transform:rotate(360deg)}}
    .bottom {
      position:absolute;inset:auto 0 0;display:flex;align-items:center;gap:var(--gap);
      padding:28px var(--edge-r) var(--dock-bottom) var(--edge-l);
      background:linear-gradient(transparent,#070a126b 34%,#06070de8);pointer-events:auto;
    }
    .bottom .row,.jump-group,.volume-group {display:flex;align-items:center;gap:var(--gap)}
    .timeline {display:flex;align-items:center;gap:8px;flex:1;min-width:0;margin-inline:4px}
    .scrubber {flex:1}
    .scrubber {position:relative;height:25px;min-width:0;display:grid;align-items:center}
    .seek-hint {
      position:absolute;
      left:clamp(21px,var(--seek-peek, 50%),calc(100% - 21px));
      bottom:23px;
      transform:translateX(-50%);
      padding:4px 7px;
      border:1px solid #ffffff30;
      border-radius:6px;
      background:#23282ff7;
      color:#f6f2ff;
      pointer-events:none;
      font:600 11px/1 Verdana,Arial,sans-serif;
      font-variant-numeric:tabular-nums;
    }
    .rail {
      position:absolute;
      inset:50% 0 auto;
      height:5px;
      transform:translateY(-50%);
      border-radius:99px;
      background:#aeb5d054;
      pointer-events:none;
      overflow:hidden;
    }
    .rail>span {position:absolute;inset:0 auto 0 0;width:0;border-radius:99px}
    .buffer {background:#c9cfe67d}
    .played {background:var(--accent)}
    input[type="range"] {accent-color:var(--meter);cursor:pointer}
    [data-action="seek"] {
      appearance:none;
      width:100%;
      min-width:0;
      height:25px;
      margin:0;
      padding:0;
      position:relative;
      background:none;
    }
    [data-action="seek"]::-moz-range-track {height:4px;background:transparent;border:none}
    [data-action="seek"]::-moz-range-progress {height:4px;border-radius:99px;background:var(--accent)}
    [data-action="seek"]::-webkit-slider-runnable-track {height:4px;background:transparent;border:none}
    [data-action="seek"]::-moz-range-thumb {height:12px;width:12px;border:2px solid #fff;border-radius:50%;background:#fafbff}
    [data-action="seek"]::-webkit-slider-thumb {appearance:none;height:12px;width:12px;margin-top:-4px;border:2px solid #fff;border-radius:50%;background:#fafbff}
    output {white-space:nowrap;font:600 12px/1.1 Verdana,Arial,sans-serif;font-variant-numeric:tabular-nums;color:#e3e5f6}
    .row {display:flex;align-items:center;gap:5px}
    .clock {border:0;background:transparent;color:var(--ink);padding:4px 2px;font-family:inherit;font-size:13px;line-height:1;font-variant-numeric:tabular-nums;white-space:nowrap}
    .bottom .surface {
      position:relative;min-width:var(--control);width:var(--control);height:var(--control);min-height:var(--control);
      padding:0;border:1px solid transparent;border-radius:5px;background:transparent;
    }
    .bottom .surface:hover {border-color:transparent;background:var(--accent);color:white}
    .bottom :is(.surface,.clock):focus-visible,.top-actions .surface:focus-visible {outline-offset:-2px}
    .bottom .surface[aria-pressed="true"] {color:var(--accent)}
    .bottom .surface:disabled {opacity:.33}
    .jump {font-size:12px;font-weight:650;font-variant-numeric:tabular-nums}
    .jump-group .surface {min-height:30px;padding:0 9px;border-radius:5px}
    .settings-space {width:var(--control);height:var(--control);pointer-events:none}
    .volume-group [data-action="volume"] {width:clamp(44px,7vw,80px);height:22px;margin:0 3px 0 0}
    .touch {position:absolute;right:var(--edge-r);bottom:var(--dock-bottom);min-height:30px;font-size:12px}
    .cuts {
      position:absolute;right:var(--edge-r);bottom:calc(var(--dock-bottom) + var(--control) + 10px);
      z-index:1;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px;max-width:calc(100% - 24px);
    }
    .bottom[hidden]+.cuts {bottom:var(--dock-bottom);right:calc(var(--edge-r) + 100px)}
    .cuts .surface {min-height:35px;background:#23282f}
    .skip-count {
      display:grid;
      min-width:28px;
      min-height:28px;
      place-items:center;
      padding:0 6px;
      border-radius:7px;
      background:#155c7c;
      color:#fff;
      font-weight:720;
      font-variant-numeric:tabular-nums;
      white-space:nowrap;
      pointer-events:none;
    }
    .panel {
      position:absolute;z-index:3;inset:auto var(--edge-r) calc(var(--dock-bottom) + var(--control) + 6px) auto;display:flex;flex-direction:column;
      width:min(260px,calc(100% - var(--edge-r) - var(--edge-l)));max-height:min(480px,calc(100% - var(--control) - var(--dock-bottom) - 14px));
      border:1px solid transparent;border-radius:10px;pointer-events:auto;
    }
    .panel-skin {
      position:absolute;z-index:-1;inset:-1px;pointer-events:none;border-radius:inherit;
      border:1px solid #ffffff35;background:#23282ff7;box-shadow:0 6px 26px #0007;
    }
    .panel > .panel-content {border-radius:0 0 9px 9px}
    #yani-episode-panel {
      inset:max(51px,calc(env(safe-area-inset-top) + 41px)) auto auto var(--edge-l);
      max-height:min(440px,calc(100% - max(51px,calc(env(safe-area-inset-top) + 41px)) - 6px));
    }
    .panel-head {display:flex;align-items:center;gap:7px;min-height:40px;padding:2px 6px 2px 12px;border-bottom:1px solid #ffffff1f}
    .panel-head strong {min-width:0;flex:1;font-size:13px;font-weight:650}
    .panel-head .surface {min-height:32px;min-width:32px;padding:0;border-color:transparent;border-radius:5px;background:transparent}
    .panel-head .menu-back {margin-left:-7px}
    .menu-back::before,.menu-link::after {
      content:"";width:7px;height:7px;border:solid currentColor;border-width:1.6px 1.6px 0 0;background:none;
      transform:rotate(45deg);clip-path:none;opacity:.85;
    }
    .menu-back::before {transform:rotate(-135deg)}
    .panel-content {min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:7px}
    .menu-link,.choice {
      display:flex;align-items:center;gap:9px;width:100%;min-height:37px;padding:7px 8px;
      border:0;border-radius:5px;background:none;color:var(--ink);font-size:13px;text-align:left;line-height:1.25;
    }
    .menu-link:hover,.choice:hover,.panel-head .surface:hover {background:#ffffff14}
    .menu-value {min-width:0;margin-left:auto;max-width:48%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e5edf2;font-size:12px}
    .menu-link::after {margin:0 3px 0 auto;flex-shrink:0}
    .menu-link:has(.menu-value)::after {margin-left:1px}
    .choice::before {content:"";flex:none;width:9px;height:9px;border:1px solid #92929b;border-radius:50%}
    .choice[aria-pressed="true"] {color:#fff;background:#00b2ff29}
    .choice[aria-pressed="true"]::before {border:3px solid var(--accent);background:var(--panel)}
    .select-source {display:none}
    .setting {display:grid;grid-template-columns:minmax(0,1fr) minmax(0,104px);align-items:center;gap:7px;padding:4px 5px;min-height:38px;font-size:12px}
    .setting.toggle-setting {grid-template-columns:minmax(0,1fr) auto}
    .setting input[type="checkbox"] {width:17px;height:17px;accent-color:var(--accent)}
    .setting select {min-width:0;width:100%;min-height:30px;padding:2px 6px;border:1px solid #fff3;border-radius:5px;background:#363e48;color:var(--ink);cursor:pointer}
    .compact-volume {display:none}
    .compact-volume input {min-width:0;width:100%;margin:0}
    .zoom-row {display:flex;align-items:center;gap:2px;margin:2px 3px 8px;padding:2px;background:#363e48;border-radius:7px}
    .zoom-row .surface {flex:1;min-height:33px;padding:0 6px;border:0;border-radius:5px;background:transparent}
    .zoom-row [data-action="zoom-reset"] {flex:2;color:#fff;font-variant-numeric:tabular-nums}
    .panel-actions {display:flex;flex-wrap:wrap;gap:5px;padding:6px 3px}
    .panel-actions .surface,.minor {min-height:33px;padding:0 10px;font-size:12px;border-radius:6px}
    .minor {margin:5px}
    .hotkeys {margin:4px 4px 6px;padding:5px 0;border-block:1px solid #ffffff21}
    .hotkeys summary {padding:4px;cursor:pointer;font-size:12px}
    .hotkeys dl {display:grid;grid-template-columns:max-content 1fr;gap:4px 9px;margin:6px;font-size:11px}
    .hotkeys dt {color:var(--accent);font-weight:650}
    .hotkeys dd {margin:0;color:var(--muted)}
    .diagnostics {margin:4px;padding:6px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;font:12px/1.6 ui-monospace,monospace}
    .copy-status {display:block;margin:4px;font-size:12px}
    .episode-tools {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;margin:0 0 7px}
    .episode-tools input {
      min-width:0;
      width:100%;
      min-height:34px;
      padding:0 9px;
      border:1px solid var(--line);
      border-radius:7px;
      background:#22283c;
      color:var(--ink);
      font-size:12px;
    }
    .episode-tools .surface {min-height:34px;min-width:48px;padding:0 7px;font-size:11px}
    .episode-empty {margin:6px 3px 4px;color:var(--muted);font-size:12px}
    .episode-list {display:grid;grid-template-columns:repeat(auto-fill,minmax(42px,1fr));align-content:start;gap:6px;margin:0}
    .episode-list button {
      min-height:41px;
      padding:0 4px;
      border:1px solid #ffffff25;
      border-radius:8px;
      background:#353d47;
      color:var(--ink);
      font-variant-numeric:tabular-nums;
    }
    .episode-list button:has(.episode-number) {
      display:grid;
      justify-items:center;
      align-content:center;
      gap:3px;
      padding:6px 5px;
    }
    .episode-number {font-weight:700;line-height:1}
    .episode-progress {
      display:block;
      width:100%;
      height:3px;
      border-radius:99px;
      overflow:hidden;
      background:#b6b8d44f;
      pointer-events:none;
    }
    .episode-progress > i {display:block;width:0;height:100%;border-radius:inherit;background:var(--meter)}
    .episode-time {font-size:10px;line-height:1;color:#d7d9ec;white-space:nowrap}
    .episode-list button:hover {background:#3b4650}
    .episode-list :is([aria-current="true"],[aria-current="page"],[data-active]) {
      border-color:var(--accent);
      color:#fff;
      background:#185470;
    }
    .episode-list :is([data-watched],.watched) {box-shadow:inset 0 -2px var(--meter)}
    .end-card {
      position:absolute;
      inset:0;
      z-index:3;
      display:grid;
      place-content:center;
      justify-items:center;
      gap:13px;
      max-height:100%;
      overflow:auto;
      padding:14px;
      background:linear-gradient(#1b2028f2,#10151bf7);
      text-align:center;
      pointer-events:auto;
    }
    .end-card strong {font-size:clamp(16px,4vw,25px);line-height:1.15}
    .end-actions {display:flex;flex-wrap:wrap;justify-content:center;gap:7px}
    .end-actions .surface {min-height:36px}
    .end-actions [data-action="end-next"] {background:#00b2ff;color:#052c3b;border-color:transparent;font-weight:730}
    .end-actions [data-action="end-next"]:hover {background:#5fd0ff}
    .region,.error {
      position:absolute;
      inset:0;
      display:grid;
      place-content:center;
      justify-items:center;
      gap:10px;
      padding:10px;
      text-align:center;
      overflow:auto;
      background:linear-gradient(#1c232cf2,#111820f7);
      pointer-events:auto;
    }
    .region.embedded {display:block;padding:0;overflow:hidden;background:#111523}
    .region p,.error p {margin:4px 0 0;color:#d1d0e6;font-size:12px}
    .region strong,.error strong {display:block;font-size:clamp(15px,3.7vw,23px);line-height:1.12}
    .region .row {flex-wrap:wrap;justify-content:center}
    .region iframe {position:absolute;inset:0;width:100%;height:100%;border:0;padding-top:37px;background:#111523}
    .trailer-bar {
      position:absolute;
      z-index:1;
      inset:0 0 auto;
      height:37px;
      display:flex;
      align-items:center;
      gap:10px;
      padding:3px 8px;
      background:#191b30;
      border-bottom:1px solid #bfafff3b;
    }
    .trailer-bar .surface {min-height:28px;font-size:11px;padding:0 7px}
    .region a {color:var(--meter);font-size:12px;text-underline-offset:2px}
    .region [data-action="trailer"] {background:#00b2ff;border-color:transparent;color:#052c3b;font-weight:730}
    .region [data-action="trailer"]:hover {background:#5fd0ff}
    @media (pointer:coarse) {
      :host {--control:40px}
      .volume-group [data-action="volume"] {display:none}
      .compact-volume {display:grid}
      .menu-link,.choice {min-height:42px}
      .top .selector {height:37px}
    }
    @media (max-width:590px) {
      :host {--edge-l:max(7px,env(safe-area-inset-left));--edge-r:max(7px,env(safe-area-inset-right));--dock-bottom:max(4px,env(safe-area-inset-bottom))}
      .top {padding-top:max(6px,env(safe-area-inset-top));padding-bottom:12px;gap:4px}
      .heading {gap:3px}
      .selector {font-size:11px;padding-left:7px;padding-right:20px;background-position:right 6px center}
      .selector:disabled {padding-right:7px}
      .context {font-size:11px}
      .bottom {display:grid;grid-template-columns:var(--control) minmax(0,1fr);row-gap:0;padding-top:12px}
      .timeline {grid-column:1/-1;grid-row:1;margin:0 2px;gap:6px}
      .bottom>.row {justify-self:end}
      .selectors {gap:4px}
      .volume-group [data-action="volume"] {display:none}
      .compact-volume {display:grid}
      .clock {font-size:13px}
      .cuts {bottom:calc(var(--dock-bottom) + var(--control) + 26px)}
      .cuts .surface {min-height:31px;padding:0 8px;font-size:12px}
      .end-card,.region {gap:8px}
      .end-actions,.region .row {gap:4px}
      .end-actions .surface,.region .surface {min-height:32px;padding:0 7px;font-size:12px}
    }
    @media (max-width:470px) {
      .bottom [data-action="quick-captions"] {display:none}
      :host {--control:36px}
      .launch {min-height:48px;width:48px}
    }
    @media (max-width:350px) {
      :host {--control:32px;--gap:1px}
      .top .selector {height:32px;max-width:30vw}
      .top .release-selector {max-width:34vw}
    }
    @media (max-height:285px) {
      .settings-content {padding:4px}
      .panel {max-height:calc(100% - 8px);bottom:4px}
      #yani-episode-panel {top:4px;max-height:calc(100% - 8px)}
      .panel-head {min-height:34px}
      .menu-link,.choice,.setting {min-height:33px;padding-top:3px;padding-bottom:3px}
      .center {gap:4px}
      .center-actions {flex-direction:row;gap:5px}
    }
    @media (prefers-reduced-motion:no-preference) {
      .top,.bottom,.panel {transition:opacity 195ms cubic-bezier(.18,.8,.24,1)}
      .top .context,.top .start-brand,.bottom .rail {
        transition:translate 260ms cubic-bezier(.19,1.34,.33,1),opacity 175ms ease-out;
      }
      .top[data-faded] :is(.context,.start-brand) {translate:0 -9px;opacity:0}
      .bottom[data-faded] .rail {translate:0 6px;opacity:0}
      .panel-skin {
        transform-origin:bottom right;
        transition:scale 245ms cubic-bezier(.18,1.26,.33,1);
      }
      #yani-episode-panel .panel-skin {transform-origin:top left}
      .top[data-faded],.bottom[data-faded],.panel[data-faded] {
        opacity:0;transition-duration:150ms;transition-timing-function:ease-in;
      }
      .panel[data-faded] .panel-skin {scale:.93 .96;transition-duration:150ms}
      [data-settings-direction] [data-settings-view]:not([hidden]) {
        --menu-from:18px;--menu-settle:-1px;animation:yani-menu-fade 140ms ease-out;
      }
      [data-settings-direction="back"] [data-settings-view]:not([hidden]) {--menu-from:-18px;--menu-settle:1px}
      [data-settings-direction] [data-settings-view]:not([hidden]) :is(.choice > span,.menu-link > span:first-child,.setting > span:first-child) {
        pointer-events:none;animation:yani-menu-travel 230ms cubic-bezier(.17,.8,.28,1);
      }
      @keyframes yani-menu-fade {from {opacity:.18}}
      @keyframes yani-menu-travel {
        from {opacity:.05;translate:var(--menu-from) 0}
        74% {opacity:1;translate:var(--menu-settle) 0}
        to {opacity:1;translate:0 0}
      }
      .scrubber .rail {
        transition:translate 260ms cubic-bezier(.19,1.34,.33,1),opacity 175ms ease-out,scale 165ms cubic-bezier(.2,1.4,.33,1);
      }
      .scrubber:has(input:active,input:focus-visible) .rail {scale:1 1.4}
      @media (hover:hover) {.scrubber:hover .rail {scale:1 1.4}}
      .scrubber .buffer {transition:width 150ms ease-out}
      .scrubber .played {transition:background-color 120ms ease-out}
      .scrubber:has(input:active) .played {background:#63d5ff}
    }
    @media (prefers-reduced-motion:reduce) {
      .surface {transition:none}
      .spinner {animation:none}
    }
    ${buttonMotionStyles()}
    ${sceneMotionStyles()}
  </style>
  <div class="gesture-surface" data-role="gesture-surface" aria-hidden="true" hidden></div>
  <div class="gesture-preview" data-role="gesture-preview" aria-hidden="true" hidden><span data-role="gesture-label"></span></div>
  <button class="surface touch" type="button" data-action="show" hidden>Управление</button>
  <header class="top" data-role="top" hidden>
    <div class="heading">
      <nav class="selectors" aria-label="Выбор выпуска">
        <select class="selector" data-action="season" aria-label="Сезон" hidden></select>
        <button class="selector episode-selector" type="button" data-action="episodes" title="Выбрать серию" aria-label="Серии" aria-expanded="false" aria-controls="yani-episode-panel" hidden>
          <span data-role="episode" hidden></span><span class="episode-generic">Серии</span></button>
        <select class="selector release-selector" data-action="release" aria-label="Версия озвучки" hidden></select>
      </nav>
      <strong class="context" data-role="context" hidden></strong>
    </div>
    <div class="top-actions">
      <span class="start-brand">Yani Player 4</span>
      <button class="surface icon-button" type="button" data-action="settings" data-icon="settings" title="Настройки" aria-label="Настройки" aria-expanded="false" aria-controls="yani-settings-panel">Настройки</button>
      <button class="surface" type="button" data-action="restore" hidden>Мой плеер</button>
    </div>
  </header>
  <div class="center" data-role="center" hidden>
    <div class="center-actions">
      <button class="launch" type="button" data-action="play">▶ Смотреть</button>
      <button class="surface" type="button" data-action="restart" hidden>С начала</button>
    </div>
    <span class="notice" data-role="resume-note" hidden></span>
    <div class="notice" role="status" data-role="status" hidden></div>
  </div>
  <div class="loading" data-role="loading" role="status" hidden>
    <span class="spinner" aria-hidden="true"></span>
    <span class="notice">Загружаем видео</span>
  </div>
  <div class="bottom" data-role="bottom" hidden>
    <button class="surface icon-button" type="button" data-action="toggle" data-icon="toggle" title="Воспроизведение / пауза (K)" aria-label="Воспроизвести">▶</button>
    <div class="timeline">
      <div class="scrubber">
        <output class="seek-hint" data-role="seek-hint" hidden aria-hidden="true"></output>
        <span class="rail" aria-hidden="true"><span class="buffer" data-role="buffer"></span><span class="played" data-role="played"></span></span>
        <input type="range" data-action="seek" min="0" max="0" step="0.1" value="0" aria-label="Позиция видео">
      </div>
      <button type="button" class="clock" data-role="time" data-action="time-mode" title="Длительность или остаток времени" aria-label="Переключить показ времени">0:00 / 0:00</button>
    </div>
    <div class="row">
      <button class="surface icon-button" type="button" data-action="prev" data-icon="prev" title="Предыдущая серия" aria-label="Предыдущая серия" hidden>Предыдущая</button>
      <button class="surface icon-button" type="button" data-action="next" data-icon="next" title="Следующая серия" aria-label="Следующая серия" hidden>Следующая</button>
      <div class="volume-group">
        <button class="surface icon-button" type="button" data-action="mute" data-icon="sound" aria-pressed="false" title="Звук (M)" aria-label="Выключить звук">Звук</button>
        <input type="range" data-action="volume" min="0" max="1" step="0.01" value="1" aria-label="Громкость">
      </div>
      <button class="surface icon-button" type="button" data-action="quick-captions" data-icon="cc" title="Субтитры (C)" aria-label="Субтитры" aria-pressed="false" hidden>Субтитры</button>
      <span class="settings-space" aria-hidden="true"></span>
      <button class="surface icon-button" type="button" data-action="pip" data-icon="pip" title="Картинка в картинке (P)" aria-label="Картинка в картинке" hidden>Картинка в картинке</button>
      <button class="surface icon-button" type="button" data-action="fullscreen" data-icon="fullscreen" title="Полный экран" aria-label="Полный экран">⛶</button>
    </div>
  </div>
  <div class="cuts">
    <button class="surface" type="button" data-action="skip" hidden>Пропустить опенинг</button>
    <span class="skip-count" data-role="skip-countdown" aria-label="Таймер пропуска" hidden></span>
    <button class="surface" type="button" data-action="cancel-skip" hidden>Продолжить просмотр</button>
  </div>
  <aside class="panel" id="yani-settings-panel" data-role="settings-panel" aria-label="Настройки плеера" hidden>
    <span class="panel-skin" aria-hidden="true"></span>
    <div class="panel-head">
      <button type="button" class="surface icon-button menu-back" data-settings-back title="Назад" aria-label="Назад" hidden>Назад</button>
      <strong data-settings-title>Настройки</strong>
      <button class="surface icon-button" type="button" data-action="panel-close" data-icon="close" aria-label="Закрыть настройки">Закрыть</button>
    </div>
    <div class="panel-content settings-content">
      <div data-settings-view="main" class="settings-section">
        ${settingLink('quality', 'quality-field')}
        ${settingLink('speed')}
        ${settingLink('audio', 'audio-field')}
        ${settingLink('captions', 'captions-field')}
        ${settingLink('zoom')}
        <label class="setting"><span>Язык интерфейса</span>
          <select class="menu" data-action="language" aria-label="Язык интерфейса">
            <option value="auto">Как в браузере</option><option value="ru" lang="ru">Русский</option><option value="en" lang="en">English</option>
          </select>
        </label>
        ${settingLink('advanced')}
      </div>
      <div data-settings-view="quality" hidden>${choices('quality', 'Качество видео')}</div>
      <div data-settings-view="speed" hidden>${choices('speed', 'Скорость воспроизведения',
        [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map(rate => `<option value="${rate}" ${rate === 1 ? 'selected' : ''}>${rate}×</option>`).join(''))}</div>
      <div data-settings-view="audio" hidden>${choices('audio', 'Аудиодорожка')}</div>
      <div data-settings-view="captions" hidden>
        ${choices('captions', 'Субтитры')}${settingLink('appearance', 'caption-style-field')}
      </div>
      <div data-settings-view="appearance" hidden>
        ${styleField('size','Размер текста')}${styleField('color','Цвет текста')}
        ${styleField('opacity','Непрозрачность текста')}${styleField('background','Цвет фона')}
        ${styleField('bg-opacity','Непрозрачность фона')}${styleField('outline','Контур')}${styleField('weight','Толщина букв')}
        <button class="surface minor" type="button" data-action="caption-reset">Сбросить оформление</button>
      </div>
      <div data-settings-view="zoom" hidden>
        <div class="zoom-row" role="group" aria-label="Увеличение кадра">
          <button type="button" class="surface" data-action="zoom-down" aria-label="Уменьшить масштаб">−</button>
          <button type="button" class="surface" data-action="zoom-reset" title="Сбросить масштаб" aria-label="Сбросить масштаб до 100%">100%</button>
          <button type="button" class="surface" data-action="zoom-up" aria-label="Увеличить масштаб">+</button>
        </div>
        ${choices('size', 'Размер кадра', '<option value="contain">Вписать</option><option value="cover">Обрезать края</option><option value="fill">Растянуть</option>')}
      </div>
      <div data-settings-view="advanced" hidden>
        <label class="setting compact-volume"><span>Громкость</span><input type="range" min="0" max="1" step="0.01" value="1" data-settings-volume aria-label="Громкость видео"></label>
        <label class="setting"><span>Шаг перемотки</span><select class="menu" data-action="seek-step">
          <option value="5">5 секунд</option><option value="10" selected>10 секунд</option><option value="15">15 секунд</option><option value="30">30 секунд</option>
        </select></label>
        <div class="setting"><span>Перемотка</span><div class="jump-group">
          <button class="surface jump" type="button" data-action="back" title="Назад на 10 секунд" aria-label="Назад на 10 секунд">−10</button>
          <button class="surface jump" type="button" data-action="forward" title="Вперёд на 10 секунд" aria-label="Вперёд на 10 секунд">+10</button>
        </div></div>
        <label class="setting toggle-setting"><span>Повтор серии</span><input type="checkbox" data-action="loop"></label>
        <label class="setting toggle-setting"><span>Пропускать опенинг</span><input type="checkbox" data-action="auto-intro"></label>
        <label class="setting toggle-setting"><span>Пропускать эндинг</span><input type="checkbox" data-action="auto-outro"></label>
        <label class="setting toggle-setting"><span>Автозапуск серий</span><input type="checkbox" data-action="autoplay"></label>
        <label class="setting toggle-setting"><span>Полный экран при запуске</span><input type="checkbox" data-action="auto-fullscreen"></label>
        <div class="panel-actions">
          <button class="surface" type="button" data-action="light" aria-pressed="false">Свет</button>
          <button class="surface" type="button" data-action="native">Кнопки Kodik</button>
        </div>
        <details class="hotkeys">
          <summary>Горячие клавиши</summary>
          <dl><dt>Пробел / K</dt><dd>Пуск и пауза</dd><dt>← / →</dt><dd>Перемотка</dd><dt>↑ / ↓</dt><dd>Громкость</dd><dt>0–9</dt><dd>Позиция в серии</dd><dt>&lt; / &gt;</dt><dd>Скорость</dd><dt>M / C</dt><dd>Звук / субтитры</dd><dt>F / P</dt><dd>Полный экран / PiP</dd><dt>L</dt><dd>Повтор серии</dd><dt>Esc</dt><dd>Назад</dd></dl>
        </details>
        <button type="button" class="menu-link" data-settings-open="diagnostics"><span>Сведения для отчёта об ошибке</span></button>
      </div>
      <div data-settings-view="diagnostics" hidden>
        <pre class="diagnostics" data-diagnostic-text></pre>
        <button type="button" class="surface minor" data-copy-diagnostics>Скопировать сведения</button>
        <span class="copy-status" role="status" data-copy-status></span>
      </div>
    </div>
  </aside>
  <aside class="panel" id="yani-episode-panel" data-role="episodes-panel" aria-label="Серии" hidden>
    <span class="panel-skin" aria-hidden="true"></span>
    <div class="panel-head">
      <strong>Серии</strong>
      <button class="surface icon-button" type="button" data-action="panel-close" data-icon="close" aria-label="Закрыть серии">Закрыть</button>
    </div>
    <div class="panel-content">
      <div class="episode-tools">
        <input type="search" data-action="episode-search" aria-label="Найти серию" placeholder="Найти серию">
        <button class="surface" type="button" data-action="episode-order" aria-label="Сменить порядок серий" title="Сменить порядок серий">1 → 9</button>
      </div>
      <div class="episode-list" data-role="episode-list"></div>
      <p class="episode-empty" data-role="episode-empty" hidden>Серии не найдены</p>
    </div>
  </aside>
  <section class="end-card" data-role="end-card" aria-labelledby="yani-end-title" hidden>
    <strong id="yani-end-title" data-role="end-title">Серия окончена</strong>
    <div class="end-actions">
      <button class="surface" type="button" data-action="replay">Повторить серию</button>
      <button class="surface" type="button" data-action="end-next" hidden>Следующая серия</button>
      <button class="surface" type="button" data-action="first" hidden>С первой серии</button>
      <button class="surface" type="button" data-action="end-close">К плееру</button>
    </div>
  </section>
  <section class="error" data-role="error" hidden>
    <div><strong>Видео не загрузилось</strong><p data-role="error-text">Попробуй открыть серию ещё раз.</p></div>
    <button class="surface" type="button" data-action="reload">Повторить</button>
  </section>
  <section class="region" data-role="region" hidden>
    <div data-role="region-copy">
      <strong>Серия недоступна в этом регионе</strong>
      <p data-role="trailer-status" role="status">Ищем трейлер для этого тайтла…</p>
    </div>
    <div class="row" data-role="region-actions">
      <button class="surface" type="button" data-action="trailer" hidden>Смотреть трейлер</button>
      <button class="surface" type="button" data-action="retry">Повторить</button>
      <a data-role="trailer-link" target="_blank" rel="noopener noreferrer" hidden>YouTube ↗</a>
    </div>
    <div class="trailer-bar" data-role="trailer-bar" hidden>
      <button class="surface" type="button" data-action="close-trailer">К серии</button>
      <span>Трейлер</span>
      <a data-role="trailer-link-alt" target="_blank" rel="noopener noreferrer">YouTube ↗</a>
    </div>
  </section>`;
}

function installSettingsMenu(root, t) {
  const panel = root.querySelector('[data-role="settings-panel"]');
  const content = panel.querySelector('.settings-content');
  const heading = panel.querySelector('[data-settings-title]');
  const skin = panel.querySelector('.panel-skin');
  const backButton = panel.querySelector('[data-settings-back]');
  const views = new Map(Array.from(content.querySelectorAll('[data-settings-view]'), node => [node.dataset.settingsView, node]));
  const links = new Map(Array.from(content.querySelectorAll('[data-settings-open]'), node => [node.dataset.settingsOpen, node]));
  const lists = new Map(Array.from(content.querySelectorAll('[data-options-for]'), node => [node.dataset.optionsFor, node]));
  const action = name => root.querySelector(`[data-action="${name}"]`);
  const listSelects = new Map(Array.from(lists.keys(), key => [key, action(key)]));
  const compactVolume = panel.querySelector('[data-settings-volume]');
  const volume = action('volume');
  const signatures = new WeakMap();
  const parentOf = name => ({appearance:'captions', diagnostics:'advanced'}[name] || 'main');
  let page = 'main';
  let resizeAnimation;
  let titleAnimation;
  const reducedMotion = matchMedia('(prefers-reduced-motion:reduce)');
  reducedMotion.addEventListener('change', () => {
    resizeAnimation?.cancel();
    titleAnimation?.cancel();
  });

  function showOptions(name, list) {
    const select = listSelects.get(name);
    const options = Array.from(select.options);
    const signature = JSON.stringify(options.map(option => [option.value, option.label, option.disabled]));
    if (signature !== signatures.get(list)) {
      signatures.set(list, signature);
      list.replaceChildren(...options.map(option => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'choice';
        button.dataset.choice = option.value;
        const label = document.createElement('span');
        label.textContent = option.label;
        button.append(label);
        return button;
      }));
    }
    for (let i = 0; i < options.length; i++) {
      const button = list.children[i];
      button.disabled = select.disabled || options[i].disabled;
      button.setAttribute('aria-pressed', String(i === select.selectedIndex));
    }
  }

  function sync() {
    if (page !== 'main' && (links.get(page)?.hidden || links.get(parentOf(page))?.hidden)) {
      navigate('main');
      return;
    }
    for (const [name, link] of links) {
      const output = link.querySelector('[data-value-for]');
      if (!output) continue;
      const selected = listSelects.get(name)?.selectedOptions[0];
      const value = name === 'zoom' ? action('zoom-reset').textContent : selected?.label || '';
      if (output.textContent !== value) output.textContent = value;
    }
    const currentList = lists.get(page === 'zoom' ? 'size' : page);
    if (currentList) showOptions(currentList.dataset.optionsFor, currentList);
    if (root.activeElement !== compactVolume) compactVolume.value = volume.value;
  }

  function report() {
    const media = document.querySelector('#player video, video');
    const mediaState = media?.error ? t('Ошибка {n}', {n:media.error.code}) :
      t(!media ? 'Видео ещё не загружено' : media.ended ? 'Серия окончена' : media.paused ? 'Пауза' : 'Воспроизведение');
    const details = ['Yani Player 4', t('Состояние: {state}', {state:mediaState})];
    if (media) {
      details.push(t('Готовность видео: {n} / 4', {n:media.readyState}),
        t('Кадр: {width} × {height}', {width:media.videoWidth, height:media.videoHeight}),
        t('Позиция: {n} с', {n:Math.floor(media.currentTime || 0)}),
        t('Скорость: {rate}×', {rate:media.playbackRate.toLocaleString(root.host.lang)}));
    }
    const fullscreen = document.fullscreenElement || action('fullscreen').getAttribute('aria-pressed') === 'true';
    details.push(t('Полный экран: {state}', {state:t(fullscreen ? 'да' : 'нет')}));
    panel.querySelector('[data-diagnostic-text]').textContent = details.join('\n');
    panel.querySelector('[data-copy-status]').textContent = '';
  }

  function navigate(next, focus = false, previous = '') {
    if (!views.has(next)) return;
    const changed = page !== next && focus;
    const animate = changed && !panel.hidden && !panel.inert && !reducedMotion.matches;
    const oldHeight = animate ? skin.offsetHeight : 0;
    resizeAnimation?.cancel();
    titleAnimation?.cancel();
    if (changed) content.dataset.settingsDirection = previous ? 'back' : 'forward';
    else delete content.dataset.settingsDirection;
    page = next;
    for (const [name, view] of views) view.hidden = name !== page;
    backButton.hidden = page === 'main';
    heading.textContent = links.get(page)?.firstElementChild?.textContent || t('Настройки');
    if (page === 'diagnostics') report();
    content.scrollTop = 0;
    sync();
    if (animate) {
      const newHeight = skin.offsetHeight;
      if (Math.abs(oldHeight - newHeight) > 1) {
        // Resize the backdrop around the bottom edge while the controls occupy their final positions.
        resizeAnimation = skin.animate([{height:oldHeight + 'px', top:'auto'}, {height:newHeight + 'px', top:'auto'}],
          {duration:205, easing:'cubic-bezier(.2,.8,.25,1)'});
      }
      titleAnimation = heading.animate([
        {opacity:.25, translate:previous ? '-8px 0' : '8px 0'}, {opacity:1, translate:'0 0'}
      ], {duration:170, easing:'ease-out'});
    }
    if (!focus) return;
    const view = views.get(page);
    const target = previous && !links.get(previous)?.hidden ? links.get(previous) : null;
    (target || view.querySelector('button[aria-pressed="true"]:not(:disabled)') ||
      view.querySelector('button:not([hidden]):not(:disabled),.setting select') || backButton).focus();
  }

  function back() {
    if (page === 'main') return false;
    navigate(parentOf(page), true, page);
    return true;
  }

  async function copyDiagnostics() {
    const text = panel.querySelector('[data-diagnostic-text]').textContent;
    const status = panel.querySelector('[data-copy-status]');
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = t('Сведения скопированы');
    } catch {
      const field = document.createElement('textarea');
      field.value = text;
      field.setAttribute('aria-label', t('Сведения для копирования'));
      field.style.cssText = 'position:absolute;inset:0 auto auto 0;width:1px;height:1px;opacity:0';
      panel.append(field);
      field.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch {}
      field.remove();
      panel.querySelector('[data-copy-diagnostics]').focus();
      status.textContent = t(copied ? 'Сведения скопированы' : 'Выделите и скопируйте текст выше');
    }
  }

  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-settings-open')) return navigate(button.dataset.settingsOpen, true);
    if (button.hasAttribute('data-settings-back')) return back();
    if (button.hasAttribute('data-copy-diagnostics')) return void copyDiagnostics();
    if (!button.hasAttribute('data-choice')) return;
    const select = listSelects.get(button.closest('[data-options-for]').dataset.optionsFor);
    if (button.disabled || select.disabled) return;
    select.value = button.dataset.choice;
    select.dispatchEvent(new Event('change', {bubbles:true}));
    sync();
  });
  panel.addEventListener('keydown', event => {
    const target = event.target;
    if (!target.matches('button') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft' && back()) {
      event.preventDefault();
    } else if (event.key === 'ArrowRight' && target.dataset.settingsOpen) {
      event.preventDefault();
      navigate(target.dataset.settingsOpen, true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      const options = Array.from(views.get(page).querySelectorAll('button:not([hidden]):not(:disabled)')).filter(
        option => option.getClientRects().length);
      if (!options.length) return;
      event.preventDefault();
      const index = options.indexOf(target);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
        event.key === 'ArrowDown' ? (index + 1) % options.length : (Math.max(0, index) + options.length - 1) % options.length;
      options[next].focus();
    }
  });
  compactVolume.addEventListener('input', () => {
    volume.value = compactVolume.value;
    volume.dispatchEvent(new Event('input', {bubbles:true}));
  });
  function refreshLanguage() {
    heading.textContent = links.get(page)?.firstElementChild?.textContent || t('Настройки');
    if (page === 'diagnostics') report();
  }
  return {sync, refreshLanguage, reset: () => navigate('main'), back};
}

function buttonMotionStyles() {
  return `
    :host {
      --feedback-spring:cubic-bezier(.22,1.42,.35,1);
      --feedback-out:cubic-bezier(.18,.8,.24,1);
    }
    .launch:active {transform:none}
    .icon-button::before,.launch::before {pointer-events:none}

    /* Each half of the play triangle becomes one bar of the pause icon. */
    [data-icon="toggle"] {
      --shape:polygon(20% 5%,48% 23%,48% 77%,20% 95%,20% 5%,48% 23%,92% 50%,92% 50%,48% 77%,48% 23%);
    }

    /* A real checkbox retains its label, keyboard handling and forced-colors appearance. */
    @media (forced-colors:none) {
      .setting input[type="checkbox"] {
        appearance:none;width:29px;height:17px;margin:0 2px;cursor:pointer;
        border:1px solid #71808b;border-radius:20px;background-color:#303945;
        background-image:radial-gradient(circle,#fff 0 58%,transparent 66%);
        background-position:2px center;background-size:12px 12px;background-repeat:no-repeat;
      }
      .setting input[type="checkbox"]:checked {
        background-position:calc(100% - 2px) center;background-color:#077ba3;border-color:var(--accent);
      }
    }

    .choice[aria-pressed="true"]::before {box-shadow:0 0 0 2px rgb(0 178 255 / .15)}
    [data-icon="cc"][aria-pressed="true"]::before,[data-icon="pip"][aria-pressed="true"]::before {color:var(--accent)}
    :is(.episode-tools input,.setting select,.selector):focus-visible {
      border-color:var(--accent);box-shadow:0 0 0 3px rgb(0 178 255 / .2);
    }
    .hotkeys[open] summary {color:var(--focus)}

    @media (prefers-reduced-motion:no-preference) {
      .icon-button::before,.launch::before {
        transition:scale 180ms var(--feedback-spring),translate 190ms var(--feedback-spring),
          rotate 260ms var(--feedback-spring),clip-path 165ms var(--feedback-out),color 140ms;
      }
      :where(.icon-button:focus-visible:not(:disabled))::before {scale:1.09}
      [data-icon="settings"][aria-expanded="true"]::before {rotate:58deg}
      [data-icon="fullscreen"][aria-pressed="true"]::before {scale:.83}
      [data-icon="pip"][aria-pressed="true"]::before {scale:.91;translate:1px 1px}
      [data-icon="sound"][aria-pressed="true"]::after {animation:yani-mute-mark 185ms var(--feedback-spring)}
      [data-icon="prev"],.menu-back {--press-offset:-6px}
      [data-icon="next"] {--press-offset:6px}

      :is(.selector,.menu-link,.choice,.episode-list button,.episode-tools input,.setting select,.clock,.hotkeys summary,.region a) {
        transition:background-color 145ms,border-color 145ms,color 145ms,box-shadow 180ms var(--feedback-out);
      }
      .launch {transition:background-color 145ms,box-shadow 190ms var(--feedback-out)}
      .launch:is(:focus-visible,[data-yani-press]) {
        box-shadow:0 0 0 5px rgb(0 178 255 / .26),0 0 20px rgb(0 178 255 / .37);
      }
      .episode-selector {transition-property:background-position,background-color,border-color,box-shadow}
      .episode-selector[aria-expanded="true"] {background-position:right 8px top 63%}
      .menu-link::after,.menu-back::before,.episode-number {
        transition:translate 190ms var(--feedback-spring),scale 190ms var(--feedback-spring);
      }
      .choice::before {
        transition:border-color 150ms,border-width 180ms var(--feedback-out),box-shadow 180ms,scale 220ms var(--feedback-spring);
      }
      .choice[aria-pressed="true"]::before {scale:1.15}
      .setting input[type="checkbox"] {
        transition:background-position 210ms var(--feedback-spring),background-color 170ms,border-color 160ms;
      }
      .hotkeys[open] dl {animation:yani-keys-reveal 205ms var(--feedback-out)}
      [data-action="seek"]::-webkit-slider-thumb {transition:scale 180ms var(--feedback-spring),box-shadow 180ms}
      [data-action="seek"]::-moz-range-thumb {transition:scale 180ms var(--feedback-spring),box-shadow 180ms}
      [data-action="seek"]:is(:active,:focus-visible)::-webkit-slider-thumb {scale:1.35;box-shadow:0 0 0 3px rgb(0 178 255 / .32)}
      [data-action="seek"]:is(:active,:focus-visible)::-moz-range-thumb {scale:1.35;box-shadow:0 0 0 3px rgb(0 178 255 / .32)}
      :is([data-action="volume"],[data-settings-volume]) {transition:filter 160ms}
      :is([data-action="volume"],[data-settings-volume]):is(:active,:focus-visible) {filter:drop-shadow(0 0 3px #00b2ffb3)}

      [data-yani-press]:is(.icon-button,.launch)::before {
        animation:yani-icon-press 265ms var(--feedback-out);
      }
      [data-yani-press]:is([data-icon="prev"],[data-icon="next"],.menu-back)::before {
        animation-name:yani-episode-arrow;
      }
      :is(button:not(.icon-button,.launch),select,summary,a)[data-yani-press] {
        animation:yani-button-flash 255ms var(--feedback-out);
      }
      .episode-list button[data-yani-press] .episode-number,.choice[data-yani-press]::before {
        animation:yani-tile-pop 250ms var(--feedback-out);
      }
      @keyframes yani-icon-press {
        0% {scale:.96}
        24% {scale:.69}
        62% {scale:1.19}
        85% {scale:.97}
      }
      @keyframes yani-episode-arrow {
        0% {translate:0;scale:1}
        35% {translate:var(--press-offset) 0;scale:.82}
        72% {translate:calc(var(--press-offset) * -.23) 0;scale:1.12}
      }
      @keyframes yani-tile-pop {
        20% {scale:.8}
        60% {scale:1.2}
        84% {scale:.97}
      }
      @keyframes yani-button-flash {
        0% {box-shadow:inset 0 0 0 2px rgb(59 193 255 / .6)}
        38% {box-shadow:inset 0 0 0 32px rgb(48 183 255 / .28)}
        100% {box-shadow:inset 0 0 0 32px transparent}
      }
      @keyframes yani-mute-mark {
        from {opacity:.15;scale:.25 1}
        to {opacity:1;scale:1}
      }
      @keyframes yani-keys-reveal {from {opacity:0;translate:0 -4px} to {opacity:1;translate:0}}
    }

    @media (hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference) {
      :where(.icon-button:hover:not(:disabled))::before {scale:1.09}
      .launch:hover:not(:disabled)::before {scale:1.16}
      [data-icon="next"]:hover:not(:disabled)::before,.menu-link:hover::after {translate:3px 0}
      [data-icon="prev"]:hover:not(:disabled)::before,.menu-back:hover::before {translate:-3px 0}
      [data-icon="settings"]:hover:not([aria-expanded="true"])::before {rotate:17deg}
      [data-icon="fullscreen"]:hover:not(:disabled):not([aria-pressed="true"])::before {scale:1.12}
      .episode-list button:hover:not(:disabled) .episode-number {scale:1.16;translate:0 -1px}
      .hotkeys summary:hover,.region a:hover,.clock:hover {color:var(--focus)}
      [data-action="seek"]:hover:not(:active,:focus-visible)::-webkit-slider-thumb {scale:1.22;box-shadow:0 0 0 3px rgb(0 178 255 / .24)}
      [data-action="seek"]:hover:not(:active,:focus-visible)::-moz-range-thumb {scale:1.22;box-shadow:0 0 0 3px rgb(0 178 255 / .24)}
    }
    @media (prefers-reduced-motion:reduce) {
      [data-yani-press] {color:var(--focus);outline:2px solid var(--accent);outline-offset:-2px}
    }
  `;
}

function installButtonMotion(root) {
  const pending = new WeakMap();
  function press(button) {
    if (pending.has(button)) {
      clearTimeout(pending.get(button));
      button.removeAttribute('data-yani-press');
      // Commit the previous pulse's removal before replaying a rapid second press.
      void button.offsetWidth;
    }
    button.setAttribute('data-yani-press', '');
    pending.set(button, setTimeout(() => {
      button.removeAttribute('data-yani-press');
      pending.delete(button);
    }, 290));
  }
  function feedback(event) {
    if (event.type === 'pointerdown' && (event.button !== 0 || !event.isPrimary)) return;
    if (event.type === 'click' && event.detail !== 0) return;
    const button = event.target.closest?.('button:not(:disabled), select:not(:disabled), summary, a[href]');
    if (!button) return;
    press(button);
    // The central launch control disappears on playback. Its dock counterpart stays visible.
    if (button.dataset.action === 'play') {
      const toggle = root.querySelector('[data-action="toggle"]');
      if (toggle) press(toggle);
    }
  }
  root.addEventListener('pointerdown', feedback, {capture:true, passive:true});
  root.addEventListener('click', feedback, {capture:true, passive:true});
  root.addEventListener('change', event => {
    if (event.target.matches?.('select.selector:not(:disabled),.setting select:not(:disabled)')) press(event.target);
  }, {capture:true, passive:true});
}

function sceneMotionStyles() {
  return `
    .skip-count {
      position:relative;
      font-variant-numeric:tabular-nums;
    }
    .skip-count::after {
      content:"";position:absolute;inset:auto 7px 2px;height:2px;
      border-radius:2px;background:var(--accent);pointer-events:none;
      transform:scaleX(var(--yani-skip-left,1));transform-origin:left;
    }

    @media (prefers-reduced-motion:no-preference) {
      /* Gesture and pointer readouts retain their existing centering transforms. */
      .gesture-preview,.seek-hint,.notice,.loading {
        transition:opacity 135ms ease-out,translate 175ms cubic-bezier(.2,.82,.22,1);
        transition-behavior:allow-discrete;
      }
      .gesture-preview[hidden],.seek-hint[hidden],.notice[hidden],.loading[hidden] {
        opacity:0;translate:0 4px;
      }
      @supports (transition-behavior:allow-discrete) {
        .gesture-preview,.seek-hint,.notice,.loading {
          transition-property:opacity,translate,display;
          transition-duration:135ms,175ms,135ms;
        }
      }
      @starting-style {
        .gesture-preview:not([hidden]),.seek-hint:not([hidden]),.notice:not([hidden]),.loading:not([hidden]) {
          opacity:0;translate:0 6px;
        }
      }
      .gesture-preview:not([hidden]) [data-role="gesture-label"] {
        animation:yani-readout-in 215ms ease-out;
      }
      .center:not([hidden]) .launch::after {
        content:"";position:absolute;inset:-1px;border-radius:inherit;
        border:2px solid var(--accent);pointer-events:none;
        opacity:0;animation:yani-play-ring 345ms cubic-bezier(.19,.7,.25,1);
      }
      .center:not([hidden]) .center-actions {animation:yani-state-in 155ms ease-out}
      .loading:not([hidden]) .spinner {animation-duration:690ms}
      .cuts:has(> button:not([hidden])),
      .error:not([hidden]),.end-card:not([hidden]),.trailer-bar:not([hidden]) {
        animation:yani-state-in 170ms ease-out;
      }
      .error:not([hidden]) > div,.end-card:not([hidden]) [data-role="end-title"],
      .region:not([hidden]) [data-role="region-copy"]:not([hidden]),
      .trailer-bar:not([hidden]) > span {
        animation:yani-state-rise 245ms cubic-bezier(.19,.77,.24,1);
      }
      .end-card:not([hidden]) .end-actions,.region:not([hidden]) [data-role="region-actions"]:not([hidden]) {
        animation:yani-state-in 170ms 35ms ease-out backwards;
      }
      .region:has([data-action="trailer"]:not([hidden])) [data-role="trailer-status"] {
        animation:yani-readout-in 205ms ease-out;
      }
      .skip-count::after {transition:transform 120ms linear}
      @keyframes yani-state-in {from {opacity:0} to {opacity:1}}
      @keyframes yani-state-rise {
        from {opacity:0;translate:0 9px}
        72% {opacity:1;translate:0 -1px}
        to {opacity:1;translate:0 0}
      }
      @keyframes yani-readout-in {
        from {opacity:.25;scale:.90}
        66% {opacity:1;scale:1.04}
        to {opacity:1;scale:1}
      }
      @keyframes yani-play-ring {
        0% {opacity:.7;scale:.88}
        58% {opacity:.27}
        100% {opacity:0;scale:1.46}
      }
    }
  `;
}

function updateSceneCountdown(element, leftMilliseconds, t) {
  const remaining = Math.max(0, leftMilliseconds);
  const seconds = Math.ceil(remaining / 1000);
  const text = t('Через {n} с', {n:seconds});
  const fraction = String(Math.min(1, remaining / 5000).toFixed(3));
  if (element.style.getPropertyValue('--yani-skip-left') !== fraction) {
    element.style.setProperty('--yani-skip-left', fraction);
  }
  if (element.textContent === text) return;
  const ticking = !element.hidden && element.textContent !== '';
  element.textContent = text;
  if (ticking && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.animate([{scale:'.93'}, {scale:'1.045',offset:.55}, {scale:'1'}],
      {duration:185,easing:'cubic-bezier(.22,.75,.35,1)'});
  }
}

  function cleanEpisodeNumber(value) {
    return String(value || '').trim().replace(/^0+(?=\d)/, '');
  }

  function getEpisodeEntries(frame, src) {
    if (!(frame instanceof HTMLIFrameElement) || !frame.isConnected ||
      src?.origin !== kodikOrigin || frame.src !== src.href) return [];

    const legacy = location.hostname === 'old.yummyani.me';
    const boundary = legacy ? frame.closest('#video') : frame.closest('section') || frame.closest('main');
    if (!boundary) return [];
    const stripSelector = legacy ? '.Yqy0' : '.Bf';
    const entrySelector = legacy ? '.Y56k' : '[role="button"][data-selected]';
    const fromUrl = cleanEpisodeNumber(src.searchParams.get('episode'));
    const isSelected = legacy ? button => button.classList.contains('pQCG') :
      button => button.dataset.selected === '1';

    // Stop at the nearest common ancestor of the active iframe and its episode strip.
    // Recommendation carousels and watch-history buttons must never become episode controls.
    for (let scope = frame.parentElement; scope && boundary.contains(scope); scope = scope.parentElement) {
      // Modern YummyAnime pairs each episode with its own watched/unwatched button.
      // These semantic controls survive changes to the site's generated CSS classes.
      let buttons = legacy ? [] : [...scope.querySelectorAll(entrySelector)]
        .filter(button => button.nextElementSibling?.matches('button[aria-label]'));
      if (buttons.length) {
        const strip = buttons[0].parentElement.parentElement;
        if (buttons.some(button => button.parentElement.parentElement !== strip)) return [];
      } else {
        const strips = scope.querySelectorAll(stripSelector);
        if (strips.length > 1) return [];
        if (!strips.length) continue;
        buttons = [...strips[0].querySelectorAll(entrySelector)];
      }
      const entries = buttons.map(button => ({
        number: cleanEpisodeNumber(button.textContent),
        current: isSelected(button),
        watched: legacy ? button.classList.contains('oVgn') :
          /^(?:убрать|снять|удалить|remove)(?:\s|$)/iu.test(button.nextElementSibling?.getAttribute('aria-label') || '') ||
          button.classList.contains('EE'),
        button
      }));
      if (entries.length === 0 || entries.some(entry => !entry.number || entry.number.length > 48) ||
        new Set(entries.map(entry => entry.number)).size !== entries.length) return [];

      const nativeCurrent = entries.filter(entry => entry.current);
      if (nativeCurrent.length > 1 || (fromUrl && nativeCurrent.length && nativeCurrent[0].number !== fromUrl)) {
        return [];
      }
      if (!nativeCurrent.length) {
        const current = entries.find(entry => entry.number === fromUrl);
        if (!current) return [];
        current.current = true;
      }
      return entries;
    }
    return [];
  }

  function normalizeSkip(kind, start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end >= 86400) return null;
    return {kind, start, end};
  }

  function getSkipRanges(src) {
    const entries = (src?.searchParams.get('skip_button') || '').split(',');
    return entries.flatMap(entry => {
      const pieces = /^\[(opening|ending|intro|credits)\](\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/i.exec(entry.trim());
      if (!pieces) return [];
      const [, name, start, end] = pieces;
      const kind = /^(opening|intro)$/i.test(name) ? 'opening' : 'ending';
      const range = normalizeSkip(kind, Number(start), Number(end));
      return range ? [range] : [];
    });
  }

  let currentEpisodeCatalog;

  function catalogKodikKey(url) {
    if (url?.origin !== kodikOrigin) return null;
    const stableQuery = new URLSearchParams(url.search);
    for (const param of ['start_from', 'hide_resume_button', 'skip_button']) stableQuery.delete(param);
    stableQuery.sort();
    return url.pathname + '?' + stableQuery;
  }

  function getEpisodeCatalogRows(id) {
    if (!/^[1-9]\d{0,9}$/.test(String(id || ''))) return Promise.resolve([]);
    const key = String(id);
    if (!currentEpisodeCatalog || currentEpisodeCatalog.key !== key) {
      const catalogUrl = new URL('/api/anime/' + key + '/videos', location.origin);
      const catalog = {key};
      catalog.rows = fetch(catalogUrl.href, {
        headers: {Accept: 'application/json'},
        signal: AbortSignal.timeout(timeout)
      }).then(response => {
        if (!response.ok) throw new Error('Could not load episode catalog');
        return response.json();
      }).then(body => Array.isArray(body.response) ? body.response : []).catch(() => {
        if (currentEpisodeCatalog === catalog) currentEpisodeCatalog = null;
        return [];
      });
      currentEpisodeCatalog = catalog;
    }
    return currentEpisodeCatalog.rows;
  }

  async function getCatalogSkipRanges(src, id) {
    const sourceKey = catalogKodikKey(src);
    if (!sourceKey) return [];
    const sourceEpisode = cleanEpisodeNumber(src.searchParams.get('episode'));
    const matches = (await getEpisodeCatalogRows(id)).filter(row =>
      typeof row?.iframe_url === 'string' &&
      (!sourceEpisode || cleanEpisodeNumber(row.number) === sourceEpisode) &&
      catalogKodikKey(safeUrl(row.iframe_url, location.origin)) === sourceKey);
    if (matches.length !== 1) return [];

    return ['opening', 'ending'].flatMap(kind => {
      const skip = matches[0].skips?.[kind];
      if (typeof skip?.time !== 'number' || typeof skip?.length !== 'number') return [];
      const range = normalizeSkip(kind, skip.time, skip.time + skip.length);
      return range ? [range] : [];
    });
  }

  function sourceLabel(element) {
    if (!element) return '';
    const leaf = [...element.querySelectorAll('span')].find(item => !item.children.length &&
      /^(?:Озвучка|Субтитры|Плеер)(?:\s|$)/iu.test(item.textContent.trim()));
    return (leaf?.textContent || element.innerText || element.textContent || '').trim().split('\n')[0]
      .replace(/\s+\(\d+\s+эп\.\)$/u, '').trim();
  }

  function sourceCombobox(scope, kind) {
    if (!scope) return null;
    const isRelease = kind === 'release';
    const label = isRelease ? /озвучк|перевод/iu : /плеер/iu;
    const value = isRelease ? /^(?:Озвучка|Субтитры)\s/iu : /^Плеер\s/iu;
    for (const input of scope.querySelectorAll('[role="combobox"]')) {
      const current = sourceLabel(input.parentElement?.parentElement?.querySelector('[class*="singleValue"]'));
      if (current && (label.test(input.getAttribute('aria-label') || '') || value.test(current))) {
        return {input, current};
      }
    }
    return null;
  }

  function seasonEntries() {
    const currentTitle = document.querySelector('h1')?.textContent.trim();
    if (!currentTitle) return [];
    // A franchise may contain films, spin-offs and unrelated titles. Match numbered TV
    // continuations of the same name within the ordered list that contains this title.
    const split = title => {
      const match = /^(.*?)\s+(?:(?:сезон\s+)?([1-9]\d?)(?:[- ]?(?:й\s+)?сезон)?|([1-9]\d?)(?:st|nd|rd|th)\s+season)$/iu.exec(title);
      return {base: (match?.[1] || title).trim().toLowerCase(), number: match ? Number(match[2] || match[3]) : 1};
    };
    const current = split(currentTitle);
    for (const list of document.querySelectorAll('ol')) {
      const choices = [];
      for (const row of list.children) {
        const anchor = row.querySelector('a[href*="/catalog/item/"]');
        const info = anchor?.nextElementSibling?.textContent.trim();
        if (!anchor || anchor.origin !== location.origin || !/^\/catalog\/item\/[\w-]+\/?$/i.test(anchor.pathname) ||
          !/^(?:Сериал|ТВ)(?:\s*,|$)/iu.test(info || '')) continue;
        const title = anchor.textContent.trim();
        const parts = split(title);
        const selected = anchor.pathname === location.pathname;
        if (parts.base !== current.base || !selected && (!/\b(?:19|20)\d{2}\b/.test(info) ||
          /анонс|announce/iu.test(row.querySelector('[title]')?.title || ''))) continue;
        choices.push({value:anchor.pathname, number:parts.number, selected, anchor});
      }
      if (choices.some(choice => choice.selected) && choices.length > 1 &&
        new Set(choices.map(choice => choice.number)).size === choices.length) {
        return choices.sort((a, b) => a.number - b.number);
      }
    }
    if (current.number > 1 && /сезон|season/iu.test(currentTitle)) {
      return [{value:location.pathname, number:current.number, selected:true}];
    }
    return [];
  }

  function releaseChoices(rows, episode) {
    const names = new Set();
    for (const row of rows) {
      if (cleanEpisodeNumber(row?.number) !== episode || row?.data?.player !== 'Плеер Kodik') continue;
      const name = row.data.dubbing;
      if (typeof name === 'string' && name.trim() && name.length <= 120) names.add(name.trim());
    }
    return [...names];
  }

  function sourceDelay(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  async function activateSourceOption(combo, name, valid) {
    if (!combo || !valid()) return false;
    const {input, current} = combo;
    if (current === name) return true;
    const key = value => input.dispatchEvent(new KeyboardEvent('keydown', {key:value, bubbles:true, cancelable:true}));
    const alreadyOpen = input.getAttribute('aria-expanded') === 'true';
    if (!alreadyOpen) key('ArrowDown');
    for (let i = 0; i < 10 && valid() && input.isConnected; i++) {
      const list = document.getElementById(input.getAttribute('aria-controls'));
      const option = [...(list?.querySelectorAll('[role="option"]') || [])].find(item =>
        item.getAttribute('aria-disabled') !== 'true' && sourceLabel(item) === name);
      if (option) {
        option.click();
        return true;
      }
      await sourceDelay(35);
    }
    if (!alreadyOpen && input.isConnected && input.getAttribute('aria-expanded') === 'true') key('Escape');
    return false;
  }

  function displaySourceSelector(select, entries, value) {
    if (!select) return;
    select.hidden = !entries.length;
    if (entries.length !== select.options.length || entries.some((entry, index) =>
      select.options[index]?.value !== entry.value || select.options[index]?.text !== entry.label)) {
      select.replaceChildren(...entries.map(entry => new Option(entry.label, entry.value)));
    }
    select.value = value || '';
    select.disabled = entries.length < 2;
  }

function yaniMediaSettings() {
  const percentages = amounts => amounts.map(value => [String(value), value + '%']);
  const colors = [['white', 'Белый'], ['black', 'Чёрный'], ['yellow', 'Жёлтый'], ['lime', 'Зелёный'],
    ['cyan', 'Голубой'], ['blue', 'Синий'], ['magenta', 'Пурпурный'], ['red', 'Красный']];
  const caption = {
    'caption-size': percentages([50, 75, 100, 125, 150, 200, 300, 400]),
    'caption-color': colors,
    'caption-opacity': percentages([25, 50, 75, 100]),
    'caption-background': colors,
    'caption-bg-opacity': percentages([0, 25, 50, 75, 100]),
    'caption-outline': [['none', 'Без контура'], ['shadow', 'С тенью'], ['raised', 'Приподнятый'], ['edge', 'Границы']],
    'caption-weight': [['normal', 'Обычный'], ['bold', 'Жирный']]
  };
  const appearance = {'caption-size': '100', 'caption-color': 'white', 'caption-opacity': '100',
    'caption-background': 'black', 'caption-bg-opacity': '75', 'caption-outline': 'none', 'caption-weight': 'normal'};
  return {
    caption, appearance, defaults: {...appearance, zoom: 100, loop: false},
    validate(values) {
      const result = {};
      if (!values) return result;
      if (Number.isInteger(values.zoom) && values.zoom >= 50 && values.zoom <= 200 && values.zoom % 5 === 0) {
        result.zoom = values.zoom;
      }
      if (typeof values.loop === 'boolean') result.loop = values.loop;
      for (const [key, choices] of Object.entries(caption)) {
        if (choices.some(([value]) => value === values[key])) result[key] = values[key];
      }
      for (const key of ['audioChoice', 'captionChoice']) {
        if (typeof values[key] === 'string' && values[key].length <= 512) result[key] = values[key];
      }
      return result;
    }
  };
}

function installYaniMediaControls({root, mediaOptions, readPreferences, save, reveal, t}) {
  const action = name => root.querySelector(`[data-action="${name}"]`);
  const role = name => root.querySelector(`[data-role="${name}"]`);
  const optionsCache = new WeakMap();
  const style = document.createElement('style');
  document.documentElement.append(style);
  const audio = action('audio');
  const captions = action('captions');
  const quality = action('quality');
  let video = null;
  let hls = null;
  let lastCaption = '';
  let appliedStyle = '';
  let appliedTracks = {};
  const trackEvents = ['addtrack', 'removetrack', 'change'];
  const hlsEvents = ['hlsAudioTracksUpdated', 'hlsAudioTrackSwitched', 'hlsSubtitleTracksUpdated', 'hlsSubtitleTrackSwitch',
    'hlsLevelsUpdated', 'hlsLevelSwitched', 'hlsManifestParsed'];

  function setOptions(select, list, selected) {
    if (!select) return;
    const key = JSON.stringify(list.map(item => [item.value, item.label]));
    if (optionsCache.get(select) !== key) {
      select.replaceChildren(...list.map(({label, value}) => new Option(label, value)));
      optionsCache.set(select, key);
    }
    if (selected == null) select.selectedIndex = -1;
    else if (select.value !== selected) select.value = selected;
  }

  function listenTracks(list, add) {
    for (const name of trackEvents) {
      if (add) list?.addEventListener?.(name, sync);
      else list?.removeEventListener?.(name, sync);
    }
  }

  function attach(nextVideo) {
    if (video === nextVideo) return;
    listenTracks(video?.audioTracks, false);
    listenTracks(video?.textTracks, false);
    video = nextVideo;
    appliedTracks = {};
    listenTracks(video?.audioTracks, true);
    listenTracks(video?.textTracks, true);
  }

  function syncEngine() {
    // Flowplayer publishes its active hls.js engine on this API. An ad may have its own engine.
    const api = window.player?.flowApi?.engine?.hlsjs;
    const next = api && video && api.media === video ? api : null;
    if (next === hls) return;
    for (const event of hlsEvents) hls?.off?.(event, sync);
    hls = next;
    for (const event of hlsEvents) hls?.on?.(event, sync);
  }

  function stockNodes(selector) {
    return Array.from(document.querySelectorAll('#player .main-player ' + selector)).filter(node =>
      !node.matches('.blocked, .disabled, [disabled], [aria-disabled="true"]'));
  }
  const isSelected = node => node.matches('.current, .active, .selected, [aria-selected="true"]');

  function trackItem(value, suppliedLabel, language, fallback, number) {
    // Keep saved track selections compatible with 4.2, including its unnamed-track fallback.
    const identityLabel = suppliedLabel || fallback.replace('{n}', String(number));
    return {value, language, identityLabel, label:suppliedLabel || t(fallback, {n:number})};
  }

  function audioTracks() {
    const native = Array.from(video?.audioTracks || []);
    const engine = hls?.audioTracks;
    const useEngine = engine?.length && (native.length < 2 || engine.length > native.length);
    const tracks = useEngine ? engine : native;
    const items = tracks.map((track, i) => trackItem(String(i), track.label || track.name || track.language || track.lang,
      track.language || track.lang || '', 'Дорожка {n}', i + 1));
    return {items, selected: useEngine ? hls.audioTrack : native.findIndex(track => track.enabled), select(i) {
      if (!items[i]) return;
      if (useEngine) hls.audioTrack = i;
      else {
        // Enable the new track first so the media always has an active exclusive track.
        native[i].enabled = true;
        native.forEach((track, index) => { if (index !== i && track.enabled) track.enabled = false; });
      }
    }};
  }

  function captionTracks() {
    const stock = stockNodes('.fp-subtitles-dropdown [data-subtitle-index]');
    if (stock.some(node => !isOff(node))) {
      const items = stock.map((node, i) => isOff(node) ? {value:'stock-' + i, off:true, label:t('Выкл.')} :
        trackItem('stock-' + i, node.textContent.trim(), '', 'Субтитры {n}', i + 1));
      return {items, selected: stock.findIndex(isSelected), select: i => stock[i]?.click()};
    }
    const engine = hls?.subtitleTracks;
    const native = Array.from(video?.textTracks || []).filter(t => t.kind === 'subtitles' || t.kind === 'captions');
    const tracks = engine?.length ? engine : native;
    const items = [{value:'', off:true, label:t('Выкл.')}, ...tracks.map((track, i) =>
      trackItem(String(i), track.label || track.name || track.language || track.lang,
        track.language || track.lang || '', 'Субтитры {n}', i + 1))];
    const selected = engine?.length ? (hls.subtitleDisplay === false ? -1 : hls.subtitleTrack) :
      native.findIndex(track => track.mode === 'showing');
    return {items, selected: selected + 1, select(i) {
      if (!items[i]) return;
      if (engine?.length) {
        hls.subtitleDisplay = i > 0;
        hls.subtitleTrack = i - 1;
      } else {
        native.forEach((track, index) => { track.mode = index === i - 1 ? 'showing' : 'disabled'; });
      }
    }};
  }

  function isOff(node) {
    return node.matches('.disable-subtitles') || ['', '-1'].includes(node.dataset.subtitleIndex);
  }

  function qualityTracks() {
    const stock = stockNodes('.fp-quality-dropdown [data-quality]');
    if (stock.length) {
      return {items: stock.map(node => {
        const value = node.dataset.quality;
        const label = /^(auto|-1)$/i.test(value) ? t('Авто') : /^\d+$/.test(value) ? value + 'p' : node.textContent.trim() || value;
        return {value, label};
      }), selected: stock.findIndex(isSelected), select: i => stock[i]?.click()};
    }
    const levels = Array.from(hls?.levels || []);
    if (!levels.length) return {items: [], selected: -1, select() {}};
    const items = [{value: '-1', label: t('Авто')}, ...levels.map((level, i) => {
      const bitrate = Math.round((level.bitrate || 0) / 1000);
      const height = level.height;
      const duplicate = height && levels.filter(other => other.height === height).length > 1;
      const detail = bitrate ? t('{n} кбит/с', {n:bitrate}) : level.name || String(i + 1);
      return {value: String(i), label: height ? `${height}p${duplicate ? ' · ' + detail : ''}` : detail};
    })];
    const selected = hls.autoLevelEnabled ? 0 : hls.manualLevel + 1;
    return {items, selected, select(i) { if (items[i]) hls.currentLevel = Number(items[i].value); }};
  }

  function identity(item) {
    return item?.off ? 'off' : JSON.stringify([item?.identityLabel, item?.language || '']);
  }

  function remember(key, list, index) {
    if (!list.items[index]) return;
    const token = identity(list.items[index]);
    if (key === 'captionChoice' && token !== 'off') lastCaption = token;
    appliedTracks[key] = token;
    save({[key]: token});
    list.select(index);
  }

  function restoreTrack(key, list) {
    const token = readPreferences()[key];
    if (!token || appliedTracks[key] === token) return;
    const i = list.items.findIndex(item => identity(item) === token);
    if (i < 0 || !list.items.some(item => !item.off)) return;
    appliedTracks[key] = token;
    if (key === 'captionChoice' && token !== 'off') lastCaption = token;
    if (i !== list.selected) list.select(i);
  }

  function setField(key, visible) {
    const field = role(key);
    if (field && field.hidden === visible) field.hidden = !visible;
  }

  function sync() {
    const preferences = readPreferences();
    syncEngine();
    const sounds = audioTracks();
    const subs = captionTracks();
    const qualities = qualityTracks();
    restoreTrack('audioChoice', sounds);
    restoreTrack('captionChoice', subs);
    setOptions(audio, sounds.items, sounds.items[sounds.selected]?.value);
    setOptions(captions, subs.items, subs.items[subs.selected]?.value);
    setOptions(quality, qualities.items, qualities.items[qualities.selected]?.value);
    setField('audio-field', sounds.items.length > 0);
    if (audio) audio.disabled = sounds.items.length < 2;
    const hasCaptions = subs.items.some(item => !item.off);
    const quickCaptions = action('quick-captions');
    if (quickCaptions) {
      const showing = Boolean(subs.items[subs.selected] && !subs.items[subs.selected].off);
      quickCaptions.hidden = !hasCaptions;
      quickCaptions.setAttribute('aria-pressed', String(showing));
      quickCaptions.setAttribute('aria-label', t(showing ? 'Выключить субтитры' : 'Включить субтитры'));
      quickCaptions.title = quickCaptions.getAttribute('aria-label');
    }
    setField('captions-field', hasCaptions);
    setField('caption-style-field', hasCaptions);
    setField('quality-field', qualities.items.length > 1);
    if (quality) quality.hidden = qualities.items.length < 2;
    const toggle = action('loop');
    if (toggle) toggle.checked = preferences.loop;
    if (video && document.documentElement.hasAttribute('data-yani-controls') && video.loop !== preferences.loop) {
      video.loop = preferences.loop;
    }
    for (const [key, choices] of Object.entries(mediaOptions.caption)) {
      const select = action(key);
      if (select) setOptions(select, choices.map(([value, label]) => ({label:t(label), value})), preferences[key]);
    }
    const reset = action('zoom-reset');
    const display = preferences.zoom + '%';
    if (reset && reset.textContent !== display) reset.textContent = display;
    for (const [key, limit] of [['zoom-down', 50], ['zoom-up', 200]]) {
      const button = action(key);
      if (button) button.disabled = preferences.zoom === limit;
    }
    applyStyle(preferences);
  }

  function applyStyle(p) {
    const key = JSON.stringify([p.zoom, ...Object.keys(mediaOptions.caption).map(name => p[name])]);
    if (key === appliedStyle) return;
    appliedStyle = key;
    const ink = {white:'255,255,255', black:'0,0,0', yellow:'255,255,0', lime:'0,255,0',
      cyan:'0,255,255', blue:'0,0,255', magenta:'255,0,255', red:'255,0,0'};
    const color = (name, alpha) => `rgba(${ink[name]},${Number(alpha) / 100})`;
    const shadows = {none: 'none', shadow: '2px 2px 3px black', raised: '-1px -1px 0 white, 2px 2px 1px black',
      edge: '-1px -1px 0 black, 1px -1px 0 black, -1px 1px 0 black, 1px 1px 0 black'};
    const scope = 'html[data-yani-controls] #player .main-player';
    const common = `color:${color(p['caption-color'], p['caption-opacity'])} !important;
      background-color:${color(p['caption-background'], p['caption-bg-opacity'])} !important;
      font-weight:${p['caption-weight']} !important;text-shadow:${shadows[p['caption-outline']]} !important`;
    style.textContent = `${scope} video.fp-engine {scale:${p.zoom / 100} !important}
      ${scope} .fp-captions p {${common};font-size:${p['caption-size']}% !important}
      ${scope} .fp-captions p::after {display:none !important}
      ${scope} video::cue {${common};font-size:${Number(p['caption-size']) * .05}vmin !important}`;
  }

  for (const [element, key, get] of [[audio, 'audioChoice', audioTracks], [captions, 'captionChoice', captionTracks],
    [quality, '', qualityTracks]]) {
    element?.addEventListener('change', () => {
      const list = get();
      const index = list.items.findIndex(item => item.value === element.value);
      if (index < 0) return;
      if (key) remember(key, list, index);
      else list.select(index);
      reveal();
    });
  }
  for (const [key, choices] of Object.entries(mediaOptions.caption)) {
    action(key)?.addEventListener('change', event => {
      const value = event.currentTarget.value;
      if (choices.some(choice => choice[0] === value)) save({[key]: value});
      sync();
    });
  }
  action('caption-reset')?.addEventListener('click', () => { save(mediaOptions.appearance); sync(); });
  for (const [key, delta] of [['zoom-up', 5], ['zoom-down', -5], ['zoom-reset', 0]]) {
    action(key)?.addEventListener('click', () => {
      save({zoom: delta ? Math.max(50, Math.min(200, readPreferences().zoom + delta)) : 100});
      sync();
    });
  }
  function toggleLoop() {
    save({loop: !readPreferences().loop});
    sync();
  }
  action('loop')?.addEventListener('change', toggleLoop);
  function toggleCaptions() {
    const list = captionTracks();
    const off = list.items.findIndex(item => item.off);
    const first = list.items.findIndex(item => !item.off);
    if (first < 0 || off < 0) return;
    const remembered = list.items.findIndex(item => identity(item) === lastCaption);
    const target = list.selected >= 0 && list.selected !== off ? off : remembered >= 0 ? remembered : first;
    remember('captionChoice', list, target);
    sync();
  }
  action('quick-captions')?.addEventListener('click', toggleCaptions);
  return {attach, sync, toggleLoop, toggleCaptions};
}

  function installPlayerGestures(host, callbacks) {
    const surface = host.shadowRoot.querySelector('[data-role="gesture-surface"]');
    if (!surface) return;

    const tapWindow = 280;
    const accumulateWindow = 600;
    const dragThreshold = 10;
    const jumpSeconds = 5;
    let pointer;
    let tap;
    let tapTimer;
    let previewTimer;
    let showingPreview = false;

    function mediaState() {
      const state = callbacks.mediaState();
      if (!state || !Number.isFinite(state.time) || !Number.isFinite(state.duration) || state.duration <= 0) {
        return null;
      }
      return state;
    }

    function bound(time, duration) {
      return Math.min(duration, Math.max(0, time));
    }

    function showPreview(target, delta, transient = false) {
      showingPreview = true;
      clearTimeout(previewTimer);
      callbacks.preview(target, delta, true);
      if (transient) previewTimer = setTimeout(hidePreview, 700);
    }

    function hidePreview() {
      clearTimeout(previewTimer);
      if (!showingPreview) return;
      showingPreview = false;
      callbacks.preview(null, null, false);
    }

    function clearTap() {
      clearTimeout(tapTimer);
      tap = null;
    }

    function releasePointer(event) {
      const current = pointer;
      pointer = null;
      if (current && surface.hasPointerCapture?.(event.pointerId)) {
        surface.releasePointerCapture(event.pointerId);
      }
      return current;
    }

    function tapZone(x, width, mode) {
      if (mode === 'mouse') return 'center';
      if (x < width / 2 - 25) return 'left';
      if (x > width / 2 + 25) return 'right';
      return 'center';
    }

    function onTap(current, event) {
      const now = performance.now();
      const zone = tapZone(event.clientX - current.left, current.width, current.mode);
      const wait = tap?.target === undefined ? tapWindow : accumulateWindow;
      const sameChain = tap && tap.mode === current.mode && tap.zone === zone && now - tap.at <= wait;
      if (sameChain) {
        clearTimeout(tapTimer);
        if (zone === 'center') {
          clearTap();
          hidePreview();
          void callbacks.fullscreen();
        } else {
          const state = mediaState();
          if (!state) {
            clearTap();
            return;
          }
          const base = tap.base ?? state.time;
          const previousTarget = tap.target ?? state.time;
          const target = bound(previousTarget + (zone === 'left' ? -jumpSeconds : jumpSeconds), state.duration);
          tap = {at: now, zone, mode: current.mode, base, target};
          callbacks.seek(target);
          showPreview(target, target - base, true);
        }
        return;
      }

      clearTap();
      hidePreview();
      const wasVisible = callbacks.controlsVisible();
      callbacks.reveal();
      tap = {at: now, zone, mode: current.mode};
      tapTimer = setTimeout(() => {
        tap = null;
        if (wasVisible && callbacks.canUse() && (current.mode === 'mouse' || !callbacks.playing())) callbacks.toggle();
      }, tapWindow);
    }

    surface.addEventListener('pointerdown', event => {
      if (!callbacks.canUse()) return;
      if (!event.isPrimary || (pointer && pointer.id !== event.pointerId)) {
        pointer = null;
        clearTap();
        hidePreview();
        return;
      }
      if (event.button !== 0) return;
      const rect = surface.getBoundingClientRect();
      if (rect.width <= 0) return;
      pointer = {
        id: event.pointerId,
        mode: event.pointerType || 'mouse',
        x: event.clientX,
        y: event.clientY,
        started: performance.now(),
        left: rect.left,
        width: rect.width,
        vertical: false,
        drag: null
      };
      try {
        surface.setPointerCapture?.(event.pointerId);
      } catch {
        // Touch input can already have implicit pointer capture on this element.
      }
    });

    surface.addEventListener('pointermove', event => {
      if (pointer?.id !== event.pointerId || pointer.mode === 'mouse' || pointer.vertical) return;
      if (!callbacks.canUse()) {
        pointer = null;
        hidePreview();
        return;
      }
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (!pointer.drag) {
        if (Math.abs(dy) >= dragThreshold && Math.abs(dy) > Math.abs(dx)) {
          pointer.vertical = true;
          return;
        }
        if (Math.abs(dx) < dragThreshold || Math.abs(dx) < Math.abs(dy) * 1.2) return;
        const state = mediaState();
        if (!state) return;
        clearTap();
        hidePreview();
        pointer.drag = {origin: state.time, duration: state.duration};
        callbacks.reveal();
      }
      const {origin, duration} = pointer.drag;
      const target = bound(origin + dx * 0.25, duration);
      pointer.drag.target = target;
      showPreview(target, target - origin);
    });

    surface.addEventListener('pointerup', event => {
      if (pointer?.id !== event.pointerId) return;
      const current = releasePointer(event);
      if (!callbacks.canUse() || current.vertical) {
        hidePreview();
        return;
      }
      if (current.drag) {
        callbacks.seek(current.drag.target);
        showPreview(current.drag.target, current.drag.target - current.drag.origin, true);
        return;
      }
      const distance = Math.hypot(event.clientX - current.x, event.clientY - current.y);
      if (distance < dragThreshold && performance.now() - current.started < 550) onTap(current, event);
    });

    function cancel(event) {
      if (pointer?.id !== event.pointerId) return;
      releasePointer(event);
      clearTap();
      hidePreview();
    }

    surface.addEventListener('pointercancel', cancel);
    surface.addEventListener('lostpointercapture', cancel);
    surface.addEventListener('click', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
    surface.addEventListener('dblclick', event => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
  }

})();
