/**
 * Share post builder for the public promotion page.
 *
 * Draws the 1200x630 banner on a canvas and prepares the post text, network
 * links, copy and download. It carries its own PT/EN texts and follows <html lang>.
 */
(() => {
  const PAGE_URL = 'https://betbet-1hilb9.freebuff.site/divulgar/';
  const FILE_NAME = 'betbet-post-banner.png';
  const DISPLAY = '"Barlow Condensed", "Arial Narrow", sans-serif';
  const MONO = '"DM Mono", monospace';

  const STRINGS = {
    'share.text': {
      pt: 'O BetBet é um simulador de apostas entre amigos: 100 pontos, odds reais e ranking por divisões. Sem dinheiro real. Experimenta:',
      en: 'BetBet is a betting simulator among friends: 100 points, real odds and leaderboards by division. No real money. Try it:',
    },
    'share.banner.kicker': {
      pt: 'LIGA DE APOSTAS SIMULADAS ENTRE AMIGOS',
      en: 'SIMULATED BETTING LEAGUE AMONG FRIENDS',
    },
    'share.banner.line1': { pt: 'Apostas a sério.', en: 'Serious betting.' },
    'share.banner.line2': { pt: 'Dinheiro nenhum.', en: 'No real money.' },
    'share.banner.sub': {
      pt: '100 pontos, odds reais e ranking por divisões. Grátis.',
      en: '100 points, real odds and leaderboards by division. Free.',
    },
    'share.copied': { pt: 'Texto e link copiados.', en: 'Text and link copied.' },
    'share.copyFail': {
      pt: 'Não foi possível copiar. Seleciona o texto e copia à mão.',
      en: 'Could not copy. Select the text and copy it by hand.',
    },
    'share.shared': { pt: 'Partilhado.', en: 'Shared.' },
    'share.shareFail': {
      pt: 'Não foi possível abrir a partilha. Usa uma das redes ou copia o texto.',
      en: 'Could not open sharing. Use one of the networks or copy the text.',
    },
    'share.downloaded': { pt: 'Banner descarregado.', en: 'Banner downloaded.' },
    'share.downloadFail': {
      pt: 'Não foi possível gerar o banner.',
      en: 'Could not generate the banner.',
    },
    'share.button': { pt: 'Criar post', en: 'Create post' },
    'share.openAria': {
      pt: 'Criar post para as redes sociais',
      en: 'Create a social media post',
    },
    'share.close': { pt: 'Fechar', en: 'Close' },
    'share.kicker': { pt: 'Partilha o BetBet', en: 'Share BetBet' },
    'share.title': {
      pt: 'Cria um post para as redes sociais.',
      en: 'Create a post for social media.',
    },
    'share.sub': {
      pt: 'O banner já leva o nome, a mensagem e o link. Escolhe a rede social ou descarrega o banner.',
      en: 'The banner already has the name, the message and the link. Choose a network or download the banner.',
    },
    'share.bannerAlt': {
      pt: 'Banner do BetBet com o link da página de divulgação',
      en: 'BetBet banner with the promo page link',
    },
    'share.captionLabel': { pt: 'Texto do post', en: 'Post text' },
    'share.copy': { pt: 'Copiar texto e link', en: 'Copy text and link' },
    'share.native': { pt: 'Partilhar', en: 'Share' },
    'share.netsLabel': { pt: 'Redes sociais', en: 'Social networks' },
    'share.download': { pt: 'Descarregar banner (PNG)', en: 'Download banner (PNG)' },
    'share.note': {
      pt: 'No Instagram, descarrega o banner e cola o texto copiado.',
      en: 'On Instagram, download the banner and paste the copied text.',
    },
  };
  const lang = () => (document.documentElement.lang === 'en' ? 'en' : 'pt');
  const t = (key) => STRINGS[key]?.[lang()] ?? key;

  function applyLabels() {
    document.querySelectorAll('[data-share-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-share-i18n'));
    });
    document.querySelectorAll('[data-share-i18n-aria-label]').forEach((el) => {
      el.setAttribute('aria-label', t(el.getAttribute('data-share-i18n-aria-label')));
    });
  }

  const modal = document.getElementById('share-modal');
  const canvas = document.getElementById('share-banner');
  if (!modal || !canvas) return;
  const ctx = canvas.getContext('2d');
  const captionBox = document.getElementById('share-caption');
  const statusEl = document.getElementById('share-status');
  const nativeBtn = document.getElementById('share-native');

  let opener = null;
  let drawPromise = Promise.resolve();

  const logo = new Image();
  logo.src = '/icons/icon-192.png';
  const logoReady = new Promise((resolve) => {
    if (logo.complete && logo.naturalWidth) resolve();
    else {
      logo.onload = resolve;
      logo.onerror = resolve;
    }
  });

  const captionBody = () => t('share.text');
  const captionFull = () => `${captionBody()} ${PAGE_URL}`;
  const setStatus = (key) => {
    statusEl.textContent = key ? t(key) : '';
  };

  function updateContent() {
    const text = captionBody();
    const url = encodeURIComponent(PAGE_URL);
    captionBox.value = captionFull();
    const hrefs = {
      whatsapp: `https://wa.me/?text=${encodeURIComponent(captionFull())}`,
      x: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${url}`,
      telegram: `https://t.me/share/url?url=${url}&text=${encodeURIComponent(text)}`,
      facebook: `https://www.facebook.com/sharer/sharer.php?u=${url}`,
    };
    modal.querySelectorAll('[data-share-net]').forEach((a) => {
      a.href = hrefs[a.dataset.shareNet];
    });
  }

  async function ensureFonts() {
    if (!document.fonts) return;
    await Promise.all([
      document.fonts.load(`700 110px ${DISPLAY}`),
      document.fonts.load(`600 31px ${DISPLAY}`),
      document.fonts.load(`500 24px ${MONO}`),
      document.fonts.load(`500 18px ${MONO}`),
    ]).catch(() => {});
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  async function drawBanner() {
    await Promise.all([ensureFonts(), logoReady]);

    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#05070a');
    bg.addColorStop(1, '#0b1118');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(1010, -40, 0, 1010, -40, 620);
    glow.addColorStop(0, 'rgba(201, 251, 75, 0.26)');
    glow.addColorStop(0.5, 'rgba(201, 251, 75, 0.06)');
    glow.addColorStop(1, 'rgba(201, 251, 75, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    const glow2 = ctx.createRadialGradient(50, 680, 0, 50, 680, 520);
    glow2.addColorStop(0, 'rgba(142, 124, 255, 0.16)');
    glow2.addColorStop(1, 'rgba(142, 124, 255, 0)');
    ctx.fillStyle = glow2;
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.lineWidth = 2;
    roundRect(ctx, 26, 26, W - 52, H - 52, 34);
    ctx.stroke();

    if (logo.complete && logo.naturalWidth) {
      ctx.save();
      roundRect(ctx, 70, 60, 84, 84, 22);
      ctx.clip();
      ctx.drawImage(logo, 70, 60, 84, 84);
      ctx.restore();
    }

    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#eef3f6';
    ctx.font = `700 64px ${DISPLAY}`;
    ctx.fillText('BetBet', 174, 110);
    ctx.fillStyle = '#c9fb4b';
    ctx.font = `500 18px ${MONO}`;
    ctx.fillText(t('share.banner.kicker'), 176, 144);

    const line2Y = 385;
    ctx.fillStyle = '#f2f7fb';
    ctx.font = `700 110px ${DISPLAY}`;
    ctx.fillText(t('share.banner.line1'), 70, 284);
    ctx.fillStyle = '#c9fb4b';
    ctx.fillText(t('share.banner.line2'), 70, line2Y);

    ctx.fillStyle = '#b5c0ca';
    ctx.font = `600 31px ${DISPLAY}`;
    ctx.fillText(t('share.banner.sub'), 72, line2Y + 62);

    const url = PAGE_URL.replace(/^https?:\/\//, '');
    ctx.font = `500 24px ${MONO}`;
    const urlWidth = ctx.measureText(url).width;
    const pillY = 520;
    const pillH = 56;
    roundRect(ctx, 70, pillY, urlWidth + 54, pillH, 16);
    ctx.fillStyle = 'rgba(201, 251, 75, 0.10)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(201, 251, 75, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = '#c9fb4b';
    ctx.fillText(url, 97, pillY + 37);

    ctx.font = `700 30px ${DISPLAY}`;
    const badgeText = '100 PTS';
    const badgeW = ctx.measureText(badgeText).width + 46;
    const badgeX = W - 70 - badgeW;
    roundRect(ctx, badgeX, pillY, badgeW, pillH, 16);
    ctx.fillStyle = '#c9fb4b';
    ctx.fill();
    ctx.fillStyle = '#0a1002';
    ctx.fillText(badgeText, badgeX + 23, pillY + 38);
  }

  function redraw() {
    drawPromise = drawBanner().catch(() => {});
  }

  function canvasBlob() {
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  async function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        /* fall back to a temporary textarea */
      }
    }
    try {
      const tmp = document.createElement('textarea');
      tmp.value = value;
      tmp.setAttribute('readonly', '');
      tmp.style.position = 'fixed';
      tmp.style.opacity = '0';
      document.body.appendChild(tmp);
      tmp.select();
      const ok = document.execCommand('copy');
      tmp.remove();
      return ok;
    } catch {
      return false;
    }
  }

  function openModal(trigger) {
    opener = trigger;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    setStatus('');
    updateContent();
    redraw();
    modal.querySelector('.share__x').focus();
  }

  function closeModal() {
    modal.hidden = true;
    document.body.style.overflow = '';
    opener?.focus();
  }

  document.querySelectorAll('[data-share-open]').forEach((btn) => {
    btn.addEventListener('click', () => openModal(btn));
  });
  modal.querySelectorAll('[data-share-close]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) closeModal();
  });

  document.getElementById('share-copy').addEventListener('click', async () => {
    setStatus((await copyText(captionFull())) ? 'share.copied' : 'share.copyFail');
  });

  document.getElementById('share-download').addEventListener('click', async () => {
    await drawPromise;
    const blob = await canvasBlob();
    if (!blob) {
      setStatus('share.downloadFail');
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = FILE_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    setStatus('share.downloaded');
  });

  if (typeof navigator.share !== 'function') {
    nativeBtn.hidden = true;
  } else {
    nativeBtn.addEventListener('click', async () => {
      try {
        await drawPromise;
        const data = { title: document.title, text: captionBody(), url: PAGE_URL };
        const blob = await canvasBlob();
        if (blob) {
          const file = new File([blob], FILE_NAME, { type: 'image/png' });
          if (navigator.canShare?.({ files: [file] })) data.files = [file];
        }
        await navigator.share(data);
        setStatus('share.shared');
      } catch (err) {
        if (err?.name !== 'AbortError') setStatus('share.shareFail');
      }
    });
  }

  new MutationObserver(() => {
    applyLabels();
    updateContent();
    if (!modal.hidden) redraw();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

  applyLabels();
  updateContent();
})();
