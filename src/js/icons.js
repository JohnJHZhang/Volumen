/* Folio — 内联 SVG 图标集 */
(function () {
  'use strict';
  const S = (d, extra) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

  const ICON = {
    book: S('<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H9v16H5.5A1.5 1.5 0 0 1 4 18.5z"/><path d="M13 4h5.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H13z"/>'),
    bookClosed: S('<path d="M6.5 3.5h11a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-11a2 2 0 0 1 0-4h11"/>'),
    text: S('<path d="M5 6.5h14M5 11h14M5 15.5h9"/>'),
    audio: S('<path d="M9 17.5V6l9-2.2v11.4"/><circle cx="6.6" cy="18" r="2.6"/><circle cx="15.6" cy="15.6" r="2.6"/>'),
    star: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"/></svg>',
    starOutline: S('<path d="M12 3.6l2.6 5.4 5.9.8-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.2 5.9-.8z"/>'),
    /* v1.18.0（#1）：书源置顶 —— 图钉 */
    pin: S('<path d="M9.2 3.8h5.6l-.7 5.1 3.2 3.2H6.7l3.2-3.2z"/><path d="M12 12.1V20.4"/>'),
    trash: S('<path d="M5 7h14M10 7V4.8h4V7M6.5 7l.8 12.2a1.4 1.4 0 0 0 1.4 1.3h6.6a1.4 1.4 0 0 0 1.4-1.3L18.5 7"/>'),
    check: S('<path d="M5 12.5l4.5 4.5L19 7"/>'),
    /* v1.17.0（#6）：列表全选 —— 裁切框里一个勾，与「多选」的裸勾区分开 */
    selectAll: S('<rect x="3.8" y="3.8" width="16.4" height="16.4" rx="3.2"/><path d="M8.2 12.4l2.8 2.8 4.8-5.4"/>'),
    close: S('<path d="M6 6l12 12M18 6L6 18"/>'),
    plus: S('<path d="M12 5v14M5 12h14"/>'),
    more: S('<circle cx="6" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>'),
    /* v1.13.0（#2）：波形样式切换用的小图标 */
    waveBars: S('<path d="M4 20V11M9 20V6M14 20V9M19 20V13"/>'),
    waveBlocks: S('<rect x="3.4" y="13" width="4.2" height="7" rx="1.1"/><rect x="9.9" y="7.5" width="4.2" height="12.5" rx="1.1"/><rect x="16.4" y="10.5" width="4.2" height="9.5" rx="1.1"/>'),
    waveArea: S('<path d="M3 18l3.6-6.4L10.4 15l3.8-7.6L20.8 12v6z" fill="currentColor" stroke="none"/>'),
    waveLine: S('<path d="M3 12.6c2.6-6.2 4.3-6.2 6.9 0s4.3 6.2 6.9 0 2.4-4.6 4.2-1.6"/>'),
    waveDots: S('<circle cx="5" cy="12" r="1.8" fill="currentColor" stroke="none"/><circle cx="12" cy="6.8" r="1.8" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.8" fill="currentColor" stroke="none"/><circle cx="12" cy="17.2" r="1.8" fill="currentColor" stroke="none"/>'),
    folder: S('<path d="M4 7.5A1.5 1.5 0 0 1 5.5 6h3.3l1.6 2h8A1.5 1.5 0 0 1 20 9.5v8A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/>'),
    play: S('<path d="M8 5.5l10 6.5-10 6.5z" fill="currentColor" stroke="none"/>'),
    clock: S('<circle cx="12" cy="12" r="8.2"/><path d="M12 7.8V12l3 1.9"/>'),
    info: S('<circle cx="12" cy="12" r="8.4"/><path d="M12 11v5.5M12 7.8v.01"/>'),
    down: S('<path d="M12 4v11M12 15l-4-4M12 15l4-4"/><path d="M4.5 17.5v1.8a1.2 1.2 0 0 0 1.2 1.2h12.6a1.2 1.2 0 0 0 1.2-1.2v-1.8"/>'),
    globe: S('<circle cx="12" cy="12" r="8.4"/><path d="M3.6 12h16.8M12 3.6a14 14 0 0 1 0 16.8M12 3.6a14 14 0 0 0 0 16.8"/>'),
    doc: S('<path d="M13.5 3.5H7a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5z"/><path d="M13.5 3.5v5h5"/>'),
    paste: S('<rect x="6" y="4.5" width="12" height="16" rx="1.8"/><path d="M9.5 4.5V3.2h5v1.3M9.5 9.5h5M9.5 13h5M9.5 16.5h3"/>'),
    sun: S('<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>'),
    moon: S('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'),
    grid: S('<rect x="4" y="4" width="7" height="7" rx="1.4"/><rect x="13" y="4" width="7" height="7" rx="1.4"/><rect x="4" y="13" width="7" height="7" rx="1.4"/><rect x="13" y="13" width="7" height="7" rx="1.4"/>'),
    list: S('<path d="M8 6h12M8 12h12M8 18h12M4.2 6h.01M4.2 12h.01M4.2 18h.01"/>'),
    image: S('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.7"/><path d="M4 17l5-5 3.5 3.5L16 12l4 4.5"/>'),
    sort: S('<path d="M7 4v16M7 20l-2.6-2.6M7 20l2.6-2.6M16 20V4M16 4l-2.6 2.6M16 4l2.6 2.6"/>'),
    filter: S('<path d="M4 5h16l-6.2 7.6v5.9L10.2 20v-7.4z"/>'),
    panel: S('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M15 4.5v15"/>'),
    eye: S('<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'),
    search: S('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>'),
    arrowLeft: S('<path d="M15 5l-7 7 7 7"/>'),
    arrowRight: S('<path d="M9 5l7 7-7 7"/>'),
    chapters: S('<path d="M4 5.5h7v15H4zM13 5.5h7v15h-7z"/><path d="M6.5 9h2M6.5 12h2M15.5 9h2M15.5 12h2"/>'),
    words: S('<path d="M4 7V5h16v2M12 5v14M9 19h6"/>'),
    db: S('<ellipse cx="12" cy="6" rx="7.5" ry="2.8"/><path d="M4.5 6v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V6"/><path d="M4.5 12v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/>'),
    cpu: S('<rect x="7" y="7" width="10" height="10" rx="1.6"/><path d="M4 10h3M4 14h3M17 10h3M17 14h3M10 4v3M14 4v3M10 17v3M14 17v3"/>'),
    tag: S('<path d="M3.5 11.4V4.5a1 1 0 0 1 1-1h6.9l8.5 8.5-7.4 7.4z"/><circle cx="8" cy="8" r="1.5"/>'),
    link: S('<path d="M10 13.5a4 4 0 0 0 5.7 0l2.6-2.6a4 4 0 0 0-5.7-5.7L11 6.8"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-2.6 2.6a4 4 0 0 0 5.7 5.7L13 17.2"/>'),
    wand: S('<path d="M6 18L16 8"/><path d="M14.5 4.5l.8 1.8 1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8z"/><path d="M19 13l.6 1.3 1.3.6-1.3.6L19 17l-.6-1.5-1.3-.6 1.3-.6z"/>'),
    playCircle: S('<circle cx="12" cy="12" r="8.4"/><path d="M10 8.8l5.6 3.2-5.6 3.2z" fill="currentColor" stroke="none"/>'),
    bookmark: S('<path d="M7 4h10v16l-5-3.6L7 20z"/>'),
    tools: S('<path d="M14.5 3.5a4 4 0 0 0-3.6 5.7l-7 7a1.8 1.8 0 1 0 2.5 2.5l7-7a4 4 0 0 0 5.7-3.6l-2.4 2.4-2-2z"/>'),
    lock: S('<rect x="4.6" y="10.2" width="14.8" height="9.6" rx="2.2"/><path d="M8.1 10.2V7.6a3.9 3.9 0 0 1 7.8 0v2.6"/><circle cx="12" cy="15" r="1.15" fill="currentColor" stroke="none"/>'),
    unlock: S('<rect x="4.6" y="10.2" width="14.8" height="9.6" rx="2.2"/><path d="M8.1 10.2V7.6a3.9 3.9 0 0 1 7.4-1.6"/><circle cx="12" cy="15" r="1.15" fill="currentColor" stroke="none"/>'),
    headphone: S('<path d="M4 14.5v-2a8 8 0 0 1 16 0v2"/><rect x="2.6" y="13.6" width="4" height="6.2" rx="1.6"/><rect x="17.4" y="13.6" width="4" height="6.2" rx="1.6"/>'),
    comic: S('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M7.5 9h3M7.5 12.4h3M13.6 9h3M13.6 12.4h3M7.5 15.8h9.1"/>'),
    back: S('<path d="M4 9.5h9.5a4.5 4.5 0 0 1 0 9H8"/><path d="M7 6L4 9.5 7 13"/>'),
    volume: S('<path d="M4 9.5h3.4L12 5.8v12.4L7.4 14.5H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.6a7.6 7.6 0 0 1 0 10.8"/>'),
    speed: S('<circle cx="12" cy="12" r="8.4"/><path d="M12 12l3.6-2.4"/><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none"/>'),
    timer: S('<circle cx="12" cy="13" r="7.6"/><path d="M12 9.4V13l2.6 1.8M9.4 3h5.2"/>'),
    prev: S('<path d="M18 5.6v12.8L8.4 12z" fill="currentColor" stroke="none"/><rect x="4.6" y="5.2" width="2.4" height="13.6" rx="1.1" fill="currentColor" stroke="none"/>'),
    next: S('<path d="M6 5.6v12.8L15.6 12z" fill="currentColor" stroke="none"/><rect x="17" y="5.2" width="2.4" height="13.6" rx="1.1" fill="currentColor" stroke="none"/>'),
    pause: S('<rect x="7" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.4" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" stroke="none"/>'),
  };

  window.ICON = ICON;
})();
