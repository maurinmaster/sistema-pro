(() => {
  const GRID_SIZE = 48;
  const ANCHOR_X = 22;
  const ANCHOR_Y = 44;
  const OUTLINE_HEX = '#0a0a0e';

  const SKIN_COLORS = {
    branca: { light: '#ffe1c6', skin: '#f5c29b', shadow: '#cc8b65' },
    parda: { light: '#d99b66', skin: '#ba7a49', shadow: '#875029' },
    negra: { light: '#a96b38', skin: '#844c22', shadow: '#572d0e' }
  };

  const SHORT_STYLES = {
    padrao: { base: null, trim: '#ffffff', stripe: null },
    tailandes: { base: '#1d4ed8', trim: '#e62429', stripe: '#ffffff' },
    tigre: { base: '#f97316', trim: '#111827', stripe: '#f5b800' },
    preto_ouro: { base: '#161822', trim: '#f5b800', stripe: '#fde047' },
    campeao_dourado: { base: '#f5b800', trim: '#e62429', stripe: '#ffffff' }
  };

  const HAIR_PALETTES = [
    { light: '#334155', base: '#181c28', shadow: '#0b0d14' }, // 0: Preto anime
    { light: '#784829', base: '#543018', shadow: '#331a0a' }, // 1: Castanho
    { light: '#fde047', base: '#eab308', shadow: '#a16207' }, // 2: Loiro arcade
    { light: '#f87171', base: '#b91c1c', shadow: '#7f1d1d' }  // 3: Carmesim
  ];

  const DEFAULT_SPRITE_META = {
    frameWidth: 48,
    frameHeight: 48,
    framesPerRow: 4,
    stateRows: {
      IDLE: 0,
      PUNCH: 1,
      KICK: 2,
      SPECIAL: 3,
      HIT: 4,
      KO: 5
    }
  };

  const spriteSheetCache = new Map();

  function parseHexRgb(hex) {
    const clean = String(hex || '').trim().replace('#', '');
    if (clean.length === 3) {
      return {
        r: parseInt(clean[0] + clean[0], 16) || 0,
        g: parseInt(clean[1] + clean[1], 16) || 0,
        b: parseInt(clean[2] + clean[2], 16) || 0
      };
    }
    if (clean.length === 6) {
      return {
        r: parseInt(clean.slice(0, 2), 16) || 0,
        g: parseInt(clean.slice(2, 4), 16) || 0,
        b: parseInt(clean.slice(4, 6), 16) || 0
      };
    }
    return { r: 220, g: 38, b: 38 };
  }

  function rgbToHex(r, g, b) {
    const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
    return '#' + [clamp(r), clamp(g), clamp(b)].map(v => v.toString(16).padStart(2, '0')).join('');
  }

  function shadeHex(hex, pct = 0) {
    const { r, g, b } = parseHexRgb(hex);
    if (pct >= 0) {
      return rgbToHex(
        r + (255 - r) * pct,
        g + (255 - g) * pct,
        b + (255 - b) * pct
      );
    }
    const f = 1 + pct;
    return rgbToHex(r * f, g * f, b * f);
  }

  function buildThreeTone(baseHex) {
    const safe = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(baseHex || '').trim()) ? baseHex.trim() : '#e62429';
    return {
      light: shadeHex(safe, 0.30),
      base: safe,
      shadow: shadeHex(safe, -0.34)
    };
  }

  function pxRect(ctx, x, y, w, h, color) {
    if (!color || w <= 0 || h <= 0) return;
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

  function resolveSkinSet(tomPele) {
    const key = String(tomPele || 'branca').toLowerCase().trim();
    if (key === 'negra' || key === 'escura') return SKIN_COLORS.negra;
    if (key === 'parda' || key === 'morena') return SKIN_COLORS.parda;
    return SKIN_COLORS.branca;
  }

  function resolveHairConfig(cabelo, genero) {
    const raw = String(cabelo || '').toLowerCase().trim();
    const isFem = String(genero || 'M').toUpperCase() === 'F';
    const numMatch = raw.match(/(\d+)/);
    const variant = numMatch ? Math.max(1, parseInt(numMatch[1], 10)) : 1;
    const hasBeard = !isFem && (raw.includes('barba') || variant === 2 || variant === 4);
    const palette = HAIR_PALETTES[(variant - 1) % HAIR_PALETTES.length] || HAIR_PALETTES[0];

    let style = isFem ? 'fem_ponytail' : 'male_spiky';
    if (isFem) {
      if (variant % 3 === 2) style = 'fem_bob';
      else if (variant % 3 === 0) style = 'fem_long';
    } else {
      if (variant % 3 === 2) style = 'male_fade';
      else if (variant % 3 === 0) style = 'male_bangs';
    }
    return { style, hasBeard, palette, isFem };
  }

  class ChibiFighterRenderer {
    constructor(options = {}) {
      this.gridSize = Number(options.gridSize || GRID_SIZE);
      this.anchorX = Number(options.anchorX || ANCHOR_X);
      this.anchorY = Number(options.anchorY || ANCHOR_Y);
      this.bodyCanvas = null;
      this.bodyCtx = null;
      this.outlineCanvas = null;
      this.outlineCtx = null;
      this._ensureOffscreenBuffers();
    }

    _ensureOffscreenBuffers() {
      if (typeof document === 'undefined') return false;
      if (!this.bodyCanvas) {
        this.bodyCanvas = document.createElement('canvas');
        this.bodyCanvas.width = this.gridSize;
        this.bodyCanvas.height = this.gridSize;
        this.bodyCtx = this.bodyCanvas.getContext('2d', { willReadFrequently: true });
        if (this.bodyCtx) this.bodyCtx.imageSmoothingEnabled = false;
      }
      if (!this.outlineCanvas) {
        this.outlineCanvas = document.createElement('canvas');
        this.outlineCanvas.width = this.gridSize;
        this.outlineCanvas.height = this.gridSize;
        this.outlineCtx = this.outlineCanvas.getContext('2d', { willReadFrequently: true });
        if (this.outlineCtx) this.outlineCtx.imageSmoothingEnabled = false;
      }
      return Boolean(this.bodyCtx && this.outlineCtx);
    }

    static loadSpriteSheet(url, meta = {}) {
      const cleanUrl = typeof url === 'string' ? url.trim() : '';
      if (!cleanUrl) return Promise.resolve(null);
      if (spriteSheetCache.has(cleanUrl)) {
        const cached = spriteSheetCache.get(cleanUrl);
        if (cached.loaded) return Promise.resolve(cached);
        if (cached.promise) return cached.promise;
      }
      if (typeof Image === 'undefined') return Promise.resolve(null);

      const entry = {
        url: cleanUrl,
        image: new Image(),
        loaded: false,
        failed: false,
        meta: { ...DEFAULT_SPRITE_META, ...meta },
        promise: null
      };
      entry.promise = new Promise((resolve) => {
        entry.image.onload = () => {
          entry.loaded = entry.image.naturalWidth > 0 && entry.image.naturalHeight > 0;
          resolve(entry.loaded ? entry : null);
        };
        entry.image.onerror = () => {
          entry.failed = true;
          resolve(null);
        };
      });
      entry.image.crossOrigin = 'anonymous';
      entry.image.src = cleanUrl;
      spriteSheetCache.set(cleanUrl, entry);
      return entry.promise;
    }

    resolveState(cfg = {}) {
      const rawState = String(cfg.state || '').toUpperCase().trim();
      if (['IDLE', 'PUNCH', 'KICK', 'SPECIAL', 'HIT', 'KO'].includes(rawState)) {
        return rawState;
      }
      const pose = String(cfg.pose || 'idle').toLowerCase();
      if (pose === 'ko') return 'KO';
      if (cfg.isHurt) return 'HIT';
      if (pose === 'special' || pose === 'flying_knee' || pose === 'spinning_elbow') return 'SPECIAL';
      if (pose === 'kick' || pose === 'high_kick' || pose === 'teep' || pose === 'knee') return 'KICK';
      if (pose === 'jab' || pose === 'cross' || pose === 'elbow') return 'PUNCH';
      return 'IDLE';
    }

    _drawFloorAndAura(ctx, cfg, tired, scale = 3.2) {
      const isDashing = Boolean(cfg.isDashing);
      const safeScale = Math.max(1, Number(scale || 3.2));
      const floorDrop = Math.max(0, Number(cfg.groundOffset || 0)) / safeScale;
      const shadowShrink = Math.max(0.55, 1 - floorDrop / 60);
      const ovalW = Math.max(12, Math.round(22 * shadowShrink));
      const halfW = Math.round(ovalW / 2);
      const baseShadow = isDashing ? 'rgba(56, 189, 248, 0.44)' : 'rgba(5, 8, 16, 0.52)';
      const midShadow = isDashing ? 'rgba(56, 189, 248, 0.28)' : 'rgba(5, 8, 16, 0.34)';

      // Sombra elíptica pixelada escalonada sempre ancorada no chão do ringue
      pxRect(ctx, -halfW + 3, floorDrop - 2, Math.max(6, ovalW - 6), 1, midShadow);
      pxRect(ctx, -halfW, floorDrop - 1, ovalW, 2, baseShadow);
      pxRect(ctx, -halfW + 2, floorDrop + 1, Math.max(8, ovalW - 4), 1, midShadow);

      // Faíscas discretas de ritmo de treino perto dos tornozelos (sem barra marrom)
      if (cfg.emRitmoTreino) {
        const sparkShift = Math.round(Math.sin(Number(cfg.animT || 0) * 10) * 2);
        pxRect(ctx, -11, -3 - Math.abs(sparkShift), 2, 2, '#f5b800');
        pxRect(ctx, 10, -5 + sparkShift, 2, 2, '#f97316');
        pxRect(ctx, -8, -8 + Math.abs(sparkShift), 1, 1, '#fde047');
      }
      if (tired && !cfg.isHurt) {
        pxRect(ctx, -6, floorDrop, 12, 1, 'rgba(56, 189, 248, 0.22)');
      }
    }

    _applyPixelOutlineAndHurt(isHurt) {
      const w = this.gridSize;
      const h = this.gridSize;
      const src = this.bodyCtx.getImageData(0, 0, w, h);
      const dst = this.outlineCtx.createImageData(w, h);
      const s = src.data;
      const d = dst.data;
      const outlineRgb = parseHexRgb(OUTLINE_HEX);

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const a = s[i + 3];
          if (a >= 128) {
            if (isHurt) {
              d[i] = Math.min(255, Math.round(s[i] * 0.35 + 255 * 0.65));
              d[i + 1] = Math.min(255, Math.round(s[i + 1] * 0.35 + 255 * 0.65));
              d[i + 2] = Math.min(255, Math.round(s[i + 2] * 0.35 + 255 * 0.65));
              d[i + 3] = 255;
            } else {
              d[i] = s[i];
              d[i + 1] = s[i + 1];
              d[i + 2] = s[i + 2];
              d[i + 3] = 255;
            }
            continue;
          }

          let hasOpaqueNeighbor = false;
          if (x > 0 && s[(y * w + (x - 1)) * 4 + 3] >= 128) hasOpaqueNeighbor = true;
          else if (x < w - 1 && s[(y * w + (x + 1)) * 4 + 3] >= 128) hasOpaqueNeighbor = true;
          else if (y > 0 && s[((y - 1) * w + x) * 4 + 3] >= 128) hasOpaqueNeighbor = true;
          else if (y < h - 1 && s[((y + 1) * w + x) * 4 + 3] >= 128) hasOpaqueNeighbor = true;

          if (hasOpaqueNeighbor) {
            d[i] = outlineRgb.r;
            d[i + 1] = outlineRgb.g;
            d[i + 2] = outlineRgb.b;
            d[i + 3] = 255;
          }
        }
      }
      this.outlineCtx.putImageData(dst, 0, 0);
    }

    _drawChibiParts(bctx, cfg, state, animT) {
      const pose = String(cfg.pose || 'idle').toLowerCase();
      const attackPhase = cfg.attackPhase || 'active';
      const skinSet = resolveSkinSet(cfg.tomPele);
      const gloveTones = buildThreeTone(cfg.luvaCor || '#e62429');
      const shortPalette = SHORT_STYLES[cfg.shortEstilo] || SHORT_STYLES.padrao;
      const shortTones = buildThreeTone(shortPalette.base || cfg.luvaCor || '#e62429');
      const prajiedTones = buildThreeTone(cfg.prajiedCor || '#f5b800');
      const prajiedSec = cfg.prajiedCorSec || cfg.prajiedCor || '#f5b800';
      const hasTwoTonePrajied = String(prajiedSec).toLowerCase() !== String(cfg.prajiedCor || '').toLowerCase();
      const hair = resolveHairConfig(cfg.cabelo, cfg.genero);
      const tired = Boolean(cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30));

      const breathSin = Math.sin(animT * (tired ? 4.4 : 6.2));
      const bob = state === 'IDLE'
        ? Math.round(breathSin * 0.9)
        : (pose === 'walk' ? Math.round(Math.sin(animT * 14) * 1.1) : 0);
      const lean = cfg.isDashing
        ? 2
        : (state === 'HIT'
          ? -2
          : (attackPhase === 'windup'
            ? -1
            : ((pose === 'cross' || pose === 'elbow' || state === 'SPECIAL' || pose === 'clinch') ? 2 : 0)));

      if (state === 'KO' || pose === 'ko') {
        // Boneco nocauteado no tatame dentro do grid 48x48
        pxRect(bctx, 5, 34, 13, 10, skinSet.skin); // cabeça deitada
        pxRect(bctx, 5, 34, 13, 3, hair.palette.base);
        pxRect(bctx, 13, 38, 1, 1, '#111827'); // olho X
        pxRect(bctx, 15, 40, 1, 1, '#111827');
        pxRect(bctx, 14, 39, 1, 1, '#111827');
        pxRect(bctx, 13, 40, 1, 1, '#111827');
        pxRect(bctx, 15, 38, 1, 1, '#111827');
        pxRect(bctx, 18, 36, 9, 7, skinSet.shadow); // tronco
        pxRect(bctx, 27, 36, 8, 7, shortTones.base); // short
        pxRect(bctx, 27, 36, 2, 7, shortPalette.trim);
        pxRect(bctx, 35, 38, 7, 4, skinSet.skin); // pernas
        pxRect(bctx, 39, 38, 2, 4, '#ffffff'); // bandagem tornozelo
        pxRect(bctx, 19, 34, 5, 5, gloveTones.base);
        return;
      }

      const cx = this.anchorX; // 22
      const fy = this.anchorY; // 44

      // CAMADA 1: BASE ABERTA DE MUAY THAI, BANDAGENS NOS TORNOZELOS E TRONCO 3/4
      if (pose === 'check') {
        // Perna apoio + joelho alto bloqueando chute baixo
        pxRect(bctx, cx - 7, fy - 10, 4, 10, skinSet.shadow);
        pxRect(bctx, cx - 7, fy - 3, 4, 2, '#cbd5e1');
        pxRect(bctx, cx - 7, fy - 1, 5, 1, skinSet.skin);
        pxRect(bctx, cx + 2, fy - 18, 4, 8, skinSet.skin);
        pxRect(bctx, cx + 4, fy - 18, 7, 4, skinSet.light);
        pxRect(bctx, cx + 7, fy - 14, 3, 2, '#ffffff');
      } else if (pose === 'kick' || pose === 'high_kick' || pose === 'teep' || state === 'KICK') {
        // Perna de apoio plantada
        pxRect(bctx, cx - 7, fy - 10, 4, 10, skinSet.shadow);
        pxRect(bctx, cx - 7, fy - 3, 4, 2, '#cbd5e1');
        pxRect(bctx, cx - 7, fy - 1, 6, 1, skinSet.skin);

        if (pose === 'knee' || pose === 'flying_knee') {
          const ext = attackPhase === 'windup' ? 5 : 10;
          pxRect(bctx, cx + 2, fy - 17, ext, 4, skinSet.light);
          pxRect(bctx, cx + ext - 1, fy - 13, 4, 5, skinSet.skin);
          pxRect(bctx, cx + ext - 1, fy - 10, 4, 2, '#ffffff');
        } else if (attackPhase === 'windup') {
          pxRect(bctx, cx + 1, fy - 14, 6, 4, skinSet.skin);
          pxRect(bctx, cx + 4, fy - 11, 4, 5, skinSet.shadow);
        } else if (attackPhase === 'recovery') {
          pxRect(bctx, cx + 2, fy - 12, 10, 4, skinSet.skin);
          pxRect(bctx, cx + 9, fy - 12, 2, 4, '#ffffff');
        } else {
          const legY = pose === 'high_kick' ? fy - 22 : (pose === 'teep' ? fy - 15 : fy - 14);
          const legW = pose === 'teep' ? 16 : 15;
          pxRect(bctx, cx + 2, legY, legW, 4, skinSet.skin);
          pxRect(bctx, cx + 4, legY, legW - 4, 1, skinSet.light);
          pxRect(bctx, cx + legW - 3, legY, 3, 4, '#ffffff'); // bandagem
          pxRect(bctx, cx + legW, legY - (pose === 'teep' ? 1 : 0), 3, 5, skinSet.light); // pé golpeando
        }
      } else {
        // Base aberta atlética de Muay Thai + ginga rítmica no calcanhar
        const lift = state === 'IDLE' && breathSin > 0.25 ? 1 : 0;
        const stride = pose === 'walk' ? Math.round(Math.sin(animT * 14) * 2.5) : 0;
        // Perna traseira recuada com joelho flexionado
        pxRect(bctx, cx - 9 - stride, fy - 10, 4, 5, skinSet.shadow);
        pxRect(bctx, cx - 8 - stride, fy - 6, 4, 6, skinSet.shadow);
        pxRect(bctx, cx - 7 - stride, fy - 9, 2, 5, skinSet.skin);
        pxRect(bctx, cx - 8 - stride, fy - 3, 4, 2, '#cbd5e1'); // bandagem tornozelo traseiro
        pxRect(bctx, cx - 8 - stride, fy - 1, 6, 1, skinSet.skin); // pé traseiro plantado
        // Perna dianteira avançada em diagonal com brilho na canela
        pxRect(bctx, cx + 3 + stride, fy - 10 - lift, 4, 5, skinSet.skin);
        pxRect(bctx, cx + 4 + stride, fy - 6 - lift, 4, 6 - lift, skinSet.skin);
        pxRect(bctx, cx + 6 + stride, fy - 9 - lift, 2, 5, skinSet.light);
        pxRect(bctx, cx + 4 + stride, fy - 3 - lift, 4, 2, '#ffffff'); // bandagem tornozelo frontal
        pxRect(bctx, cx + 4 + stride, fy - 1 - lift, 6, 1, skinSet.light); // pé dianteiro
      }

      // Tronco 3/4 Chibi com inclinação atlética de ombros
      const torsoX = cx - 6 + lean;
      const torsoY = fy - 20 + bob;
      pxRect(bctx, torsoX, torsoY + 1, 12, 9, skinSet.skin);
      pxRect(bctx, torsoX + 2, torsoY, 9, 2, skinSet.skin); // linha ombro
      pxRect(bctx, torsoX, torsoY + 1, 3, 9, skinSet.shadow); // sombra lateral dorsal
      pxRect(bctx, torsoX + 7, torsoY + 1, 4, 5, skinSet.light); // destaque peitoral
      pxRect(bctx, torsoX + 5, torsoY + 6, 4, 1, skinSet.shadow); // definição abdômen

      if (hair.isFem) {
        pxRect(bctx, torsoX, torsoY + 2, 12, 4, '#1e293b');
        pxRect(bctx, torsoX + 1, torsoY + 2, 10, 1, '#475569');
      }

      // CAMADA 2: CALÇÃO TRADICIONAL DE MUAY THAI COM FENDA LATERAL (+ CINTURÃO)
      const shortX = cx - 8 + Math.round(lean * 0.4);
      const shortY = fy - 12 + bob;
      pxRect(bctx, shortX, shortY, 16, 4, shortTones.base);
      pxRect(bctx, shortX, shortY + 4, 7, 2, shortTones.shadow); // barra esquerda aberta
      pxRect(bctx, shortX + 9, shortY + 4, 7, 2, shortTones.light); // barra direita aberta (fenda no meio)
      pxRect(bctx, shortX, shortY + 2, 3, 4, shortTones.shadow);
      pxRect(bctx, shortX + 11, shortY + 2, 4, 3, shortTones.light);
      pxRect(bctx, shortX + 1, shortY, 14, 2, shortPalette.trim); // cós largo tradicional
      if (shortPalette.stripe) {
        pxRect(bctx, shortX + 1, shortY + 2, 2, 3, shortPalette.stripe);
        pxRect(bctx, shortX + 13, shortY + 2, 2, 3, shortPalette.stripe);
      }
      if (cfg.isBeltHolder) {
        pxRect(bctx, shortX + 1, shortY - 1, 14, 2, '#f5b800');
        pxRect(bctx, shortX + 6, shortY - 1, 4, 3, '#e62429');
        pxRect(bctx, shortX + 7, shortY, 2, 1, '#ffffff');
      }

      // CAMADA 3: OMBRO + PRAJIED FIRME NO BÍCEPS (PONTAS CAINDO JUNTO AO BRAÇO)
      const backArmX = cx - 8 + lean;
      const backArmY = torsoY + 1;
      pxRect(bctx, backArmX, backArmY, 4, 6, skinSet.shadow);
      pxRect(bctx, backArmX, backArmY + 1, 4, 3, prajiedTones.base);
      pxRect(bctx, backArmX, backArmY + 1, 1, 3, prajiedTones.shadow);
      if (hasTwoTonePrajied) {
        pxRect(bctx, backArmX + 1, backArmY + 2, 3, 1, prajiedSec);
      } else {
        pxRect(bctx, backArmX + 2, backArmY + 1, 2, 1, prajiedTones.light);
      }
      // Pontinhas do nó descendo coladas ao bíceps (evita parecer asas)
      const tailShift = Math.round(Math.sin(animT * 7) * 0.5);
      pxRect(bctx, backArmX - 1, backArmY + 3 + tailShift, 2, 2, prajiedTones.base);
      pxRect(bctx, backArmX - 1, backArmY + 5 + tailShift, 1, 2, hasTwoTonePrajied ? prajiedSec : prajiedTones.light);

      // CAMADA 4: CABEÇA ANIME CHIBI ARREDONDADA (~44% ALTURA), OLHOS NÍTIDOS, RIM LIGHT & MONGKOL
      const headX = cx - 9 + lean;
      const headY = torsoY - 18;
      // Crânio + queixo arredondado (chanfro de 1px nos cantos)
      pxRect(bctx, headX + 2, headY, 14, 1, skinSet.skin);
      pxRect(bctx, headX + 1, headY + 1, 16, 14, skinSet.skin);
      pxRect(bctx, headX + 2, headY + 15, 13, 2, skinSet.skin);
      pxRect(bctx, headX + 4, headY + 17, 9, 1, skinSet.shadow); // definição maxilar
      pxRect(bctx, headX + 1, headY + 2, 3, 13, skinSet.shadow); // sombra lado esquerdo
      pxRect(bctx, headX + 2, headY + 15, 4, 2, skinSet.shadow);
      pxRect(bctx, headX + 11, headY + 3, 5, 4, skinSet.light); // luz testa/maçã rosto
      pxRect(bctx, headX, headY + 7, 2, 4, skinSet.shadow); // orelha

      // Olhos anime expressivos + brilho especular
      const eyeY = headY + 8;
      if (state === 'HIT' || cfg.isHurt) {
        pxRect(bctx, headX + 6, eyeY, 2, 1, '#0f172a');
        pxRect(bctx, headX + 7, eyeY + 1, 2, 1, '#0f172a');
        pxRect(bctx, headX + 6, eyeY + 2, 2, 1, '#0f172a');
        pxRect(bctx, headX + 13, eyeY, 2, 1, '#0f172a');
        pxRect(bctx, headX + 12, eyeY + 1, 2, 1, '#0f172a');
        pxRect(bctx, headX + 13, eyeY + 2, 2, 1, '#0f172a');
        pxRect(bctx, headX + 10, eyeY + 5, 3, 2, '#991b1b');
      } else {
        const isFierce = state === 'PUNCH' || state === 'KICK' || state === 'SPECIAL';
        pxRect(bctx, headX + 6, eyeY - 2, 3, 1, hair.palette.shadow);
        pxRect(bctx, headX + 11, eyeY - 2, 4, 1, hair.palette.shadow);
        if (isFierce) {
          pxRect(bctx, headX + 8, eyeY - 1, 1, 1, hair.palette.shadow);
          pxRect(bctx, headX + 11, eyeY - 1, 1, 1, hair.palette.shadow);
        }
        // Olho traseiro
        pxRect(bctx, headX + 6, eyeY, 3, 4, '#ffffff');
        pxRect(bctx, headX + 7, eyeY, 2, 4, '#0f172a');
        pxRect(bctx, headX + 8, eyeY + 1, 1, 1, '#ffffff');
        // Olho dianteiro
        pxRect(bctx, headX + 11, eyeY, 4, 4, '#ffffff');
        pxRect(bctx, headX + 12, eyeY, 3, 4, '#0f172a');
        pxRect(bctx, headX + 13, eyeY + 1, 1, 1, '#ffffff');
        // Boca
        pxRect(bctx, headX + 10, eyeY + 6, isFierce ? 3 : 2, isFierce ? 2 : 1, isFierce ? '#7f1d1d' : skinSet.shadow);
      }

      if (hair.hasBeard) {
        pxRect(bctx, headX + 7, headY + 15, 8, 2, hair.palette.base);
        pxRect(bctx, headX + 9, headY + 16, 4, 1, hair.palette.shadow);
      }

      // Cabelo modular 3 tons + Rim Light de topo para recortar silhueta em fundos escuros
      pxRect(bctx, headX + 2, headY - 2, 14, 5, hair.palette.base);
      pxRect(bctx, headX + 1, headY - 1, 3, 6, hair.palette.shadow);
      pxRect(bctx, headX + 4, headY - 2, 10, 1, hair.palette.light); // rim light de topo
      pxRect(bctx, headX + 6, headY - 1, 7, 2, hair.palette.light);
      if (hair.style === 'male_spiky') {
        pxRect(bctx, headX + 3, headY - 4, 3, 2, hair.palette.base);
        pxRect(bctx, headX + 8, headY - 5, 4, 3, hair.palette.light);
        pxRect(bctx, headX + 9, headY - 5, 3, 1, '#94a3b8'); // brilho topo
        pxRect(bctx, headX + 13, headY - 3, 3, 2, hair.palette.base);
        pxRect(bctx, headX + 14, headY + 2, 3, 3, hair.palette.base);
      } else if (hair.style === 'male_fade') {
        pxRect(bctx, headX + 3, headY - 3, 12, 2, hair.palette.light);
        pxRect(bctx, headX + 5, headY - 3, 8, 1, '#94a3b8');
      } else if (hair.style === 'male_bangs') {
        pxRect(bctx, headX + 2, headY - 3, 13, 3, hair.palette.base);
        pxRect(bctx, headX + 5, headY - 3, 7, 1, hair.palette.light);
        pxRect(bctx, headX + 11, headY + 2, 5, 4, hair.palette.shadow);
      } else if (hair.style === 'fem_ponytail') {
        const ponyBob = Math.round(Math.sin(animT * 7.5) * 1);
        pxRect(bctx, headX - 4, headY + 1 + ponyBob, 4, 9, hair.palette.base);
        pxRect(bctx, headX - 5, headY + 3 + ponyBob, 2, 6, hair.palette.light);
        pxRect(bctx, headX, headY + 1, 2, 3, prajiedTones.base);
      } else if (hair.style === 'fem_bob') {
        pxRect(bctx, headX - 1, headY + 2, 3, 11, hair.palette.base);
        pxRect(bctx, headX + 15, headY + 2, 2, 7, hair.palette.shadow);
      } else if (hair.style === 'fem_long') {
        const wave = Math.round(Math.sin(animT * 6) * 1);
        pxRect(bctx, headX - 3, headY + 2, 4, 15, hair.palette.base);
        pxRect(bctx, headX - 4, headY + 8 + wave, 3, 9, hair.palette.shadow);
      }

      // Mongkol trançado na testa + pontas flutuando
      if (cfg.showMongkon) {
        const mongY = headY + 1;
        pxRect(bctx, headX, mongY, 18, 3, prajiedTones.base);
        pxRect(bctx, headX + 2, mongY, 14, 1, '#f5b800');
        pxRect(bctx, headX + 6, mongY + 1, 2, 2, prajiedSec);
        pxRect(bctx, headX + 12, mongY + 1, 2, 2, prajiedSec);
        const mFloat = Math.round(Math.sin(animT * 7) * 1);
        pxRect(bctx, headX - 4, mongY - 1 + mFloat, 4, 2, prajiedTones.base);
        pxRect(bctx, headX - 6, mongY + 1 + mFloat, 3, 2, '#f5b800');
      } else {
        pxRect(bctx, headX + 1, headY + 2, 16, 1, prajiedTones.base);
      }

      // LUVAS DE MUAY THAI & GUARDA EM 2 PLANOS (FIM DA BARRA DOURADA NO QUEIXO)
      const guardDrop = tired ? 2 : 0;
      const gColor = cfg.isParryGlow ? buildThreeTone('#38bdf8') : gloveTones;
      const gY = torsoY + guardDrop;

      if (pose === 'guard' || pose === 'check') {
        pxRect(bctx, cx + 3, gY - 1, 4, 7, skinSet.skin);
        pxRect(bctx, cx + 4, gY + 1, 4, 2, '#ffffff');
        pxRect(bctx, cx + 4, gY - 5, 6, 6, gColor.base);
        pxRect(bctx, cx + 5, gY - 5, 4, 2, gColor.light);
        pxRect(bctx, cx + 4, gY, 6, 1, gColor.shadow);
        pxRect(bctx, cx + 6, gY - 3, 2, 2, '#ffffff');
      } else if (pose === 'clinch') {
        pxRect(bctx, cx + 3 + lean, torsoY, 10, 4, skinSet.skin);
        pxRect(bctx, cx + 11 + lean, torsoY - 2, 6, 6, '#f97316');
        pxRect(bctx, cx + 12 + lean, torsoY - 2, 4, 2, '#fde047');
      } else if (pose === 'guard_break') {
        pxRect(bctx, cx - 12, torsoY + 1, 5, 4, skinSet.shadow);
        pxRect(bctx, cx + 6, torsoY + 1, 5, 4, skinSet.skin);
        pxRect(bctx, cx - 15, torsoY, 5, 5, gColor.base);
        pxRect(bctx, cx + 10, torsoY, 5, 5, gColor.base);
      } else if (pose === 'jab' || pose === 'cross' || pose === 'elbow' || pose === 'spinning_elbow' || state === 'PUNCH') {
        const isHeavy = pose === 'cross' || pose === 'spinning_elbow';
        if (attackPhase === 'windup') {
          pxRect(bctx, cx - 5, torsoY + 2, 6, 3, skinSet.skin);
          pxRect(bctx, cx - 3, torsoY, 6, 5, gColor.base);
          pxRect(bctx, cx - 2, torsoY, 4, 2, gColor.light);
        } else if (attackPhase === 'recovery') {
          pxRect(bctx, cx + 2, torsoY + 1, 7, 3, skinSet.skin);
          pxRect(bctx, cx + 8, torsoY, 5, 5, gColor.base);
        } else if (pose === 'elbow' || pose === 'spinning_elbow') {
          pxRect(bctx, cx + 2 + lean, torsoY - 1, 10, 4, skinSet.skin);
          pxRect(bctx, cx + 10 + lean, torsoY - 2, 4, 4, pose === 'spinning_elbow' ? '#c084fc' : '#ffffff');
          pxRect(bctx, cx + 3 + lean, torsoY - 4, 5, 4, gColor.base);
        } else {
          const reach = isHeavy ? 14 : 11;
          // Braço traseiro cobrindo o queixo
          pxRect(bctx, cx + 2 + lean, gY - 2, 5, 5, gColor.shadow);
          pxRect(bctx, cx + 3 + lean, gY - 2, 3, 2, gColor.base);
          // Braço golpeando estendido com faixa no punho e luva contornada
          pxRect(bctx, cx + 3 + lean, torsoY + 1, reach, 3, skinSet.skin);
          pxRect(bctx, cx + 3 + lean, torsoY + 1, reach - 2, 1, skinSet.light);
          pxRect(bctx, cx + lean + reach, torsoY + 1, 2, 3, '#ffffff');
          pxRect(bctx, cx + 2 + lean + reach, torsoY - 1, 7, 6, gColor.base);
          pxRect(bctx, cx + 3 + lean + reach, torsoY - 1, 5, 2, gColor.light);
          pxRect(bctx, cx + 2 + lean + reach, torsoY + 4, 7, 1, gColor.shadow);
          pxRect(bctx, cx + 5 + lean + reach, torsoY + 1, 2, 2, '#ffffff');
        }
      } else if (state === 'SPECIAL' || pose === 'special' || pose === 'flying_knee') {
        if (attackPhase === 'windup') {
          pxRect(bctx, cx - 6, torsoY, 7, 4, skinSet.skin);
          pxRect(bctx, cx - 8, torsoY - 2, 7, 6, '#f5b800');
        } else {
          pxRect(bctx, cx + 3 + lean, torsoY, 13, 4, skinSet.skin);
          pxRect(bctx, cx + 13 + lean, torsoY, 2, 4, '#ffffff');
          pxRect(bctx, cx + 15 + lean, torsoY - 2, 7, 7, '#f5b800');
          pxRect(bctx, cx + 17 + lean, torsoY - 1, 4, 4, '#ffffff');
        }
      } else {
        // IDLE / WALK / KICK: guarda em 2 planos separados por 1px escuro
        const glovePulse = state === 'IDLE' ? Math.round(Math.sin(animT * 6.2 + 1) * 0.6) : 0;
        // Plano 1 (traseiro): junto ao rosto, mais escuro e levemente deslocado atrás
        pxRect(bctx, cx + 2 + lean, torsoY + 1 + glovePulse, 3, 5, skinSet.shadow);
        pxRect(bctx, cx + 2 + lean, gY - 4 + glovePulse, 5, 5, gColor.shadow);
        pxRect(bctx, cx + 3 + lean, gY - 4 + glovePulse, 3, 2, gColor.base);
        // Separador de profundidade entre luva traseira e dianteira
        pxRect(bctx, cx + 6 + lean, gY - 3 + glovePulse, 1, 5, OUTLINE_HEX);
        // Plano 2 (dianteiro): avançado com pulso enfaixado e silhueta de luva arredondada
        pxRect(bctx, cx + 5 + lean, torsoY + 2 - glovePulse, 4, 5, skinSet.skin);
        pxRect(bctx, cx + 7 + lean, torsoY + 2 - glovePulse, 3, 2, '#ffffff'); // faixa do pulso
        pxRect(bctx, cx + 8 + lean, gY - 2 - glovePulse, 5, 5, gColor.base);
        pxRect(bctx, cx + 7 + lean, gY - 1 - glovePulse, 7, 3, gColor.base);
        pxRect(bctx, cx + 8 + lean, gY - 2 - glovePulse, 4, 2, gColor.light);
        pxRect(bctx, cx + 8 + lean, gY + 2 - glovePulse, 5, 1, gColor.shadow);
        pxRect(bctx, cx + 10 + lean, gY - 1 - glovePulse, 2, 1, '#ffffff');
      }
    }

    _drawPostEffects(ctx, cfg, state, animT) {
      const cx = this.anchorX;
      const fy = this.anchorY;
      const pose = String(cfg.pose || 'idle').toLowerCase();
      const attackPhase = cfg.attackPhase || 'active';

      // Aviso de telegrafo (!) em IA difícil
      if (cfg.telegraphWarning) {
        pxRect(ctx, -3, -46, 6, 6, '#f5b800');
        pxRect(ctx, -1, -45, 2, 3, '#e62429');
        pxRect(ctx, -1, -41, 2, 1, '#e62429');
      }

      // Chamas pixeladas animadas no SPECIAL (Golpe do Tigre)
      if (state === 'SPECIAL' && attackPhase !== 'windup') {
        const flicker = Math.round(Math.sin(animT * 26));
        pxRect(ctx, 13, -25 + flicker, 11, 8, 'rgba(230, 36, 41, 0.55)');
        pxRect(ctx, 16, -24 - flicker, 8, 6, '#f97316');
        pxRect(ctx, 18, -23, 5, 4, '#f5b800');
        pxRect(ctx, 20, -22 + flicker, 2, 2, '#ffffff');
      }

      // Rastro pixelado de impacto para PUNCH / KICK no frame ativo
      if (state === 'PUNCH' && attackPhase === 'active') {
        pxRect(ctx, cx - 22 + 19, fy - 44 + 21, 5, 1, '#ffffff');
        pxRect(ctx, cx - 22 + 21, fy - 44 + 24, 4, 1, '#f5b800');
      }
      if (state === 'KICK' && attackPhase === 'active') {
        const arcY = pose === 'high_kick' ? -26 : -17;
        pxRect(ctx, 14, arcY, 6, 2, '#f5b800');
        pxRect(ctx, 17, arcY - 2, 4, 2, '#ffffff');
      }

      // Gotículas de suor quando cansado
      if (cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30)) {
        const drop = Math.floor((animT * 18) % 6);
        pxRect(ctx, -5, -36 + drop, 1.5, 2.5, '#38bdf8');
      }

      // Estrelas girando quando atordoado / guarda quebrada / KO
      if (cfg.isStunned || pose === 'guard_break' || state === 'KO') {
        const sx = Math.round(Math.sin(animT * 16) * 5);
        pxRect(ctx, sx - 1, -42, 2, 2, '#f5b800');
        pxRect(ctx, -sx - 1, -41, 2, 2, '#ffffff');
      }
    }

    _drawSpriteSheetFrame(ctx, cfg, state, animT) {
      const sheetUrl = cfg.spriteSheetUrl;
      if (!sheetUrl) return false;
      let entry = spriteSheetCache.get(sheetUrl);
      if (!entry) {
        ChibiFighterRenderer.loadSpriteSheet(sheetUrl, cfg.spriteSheetMeta);
        return false;
      }
      if (!entry.loaded) return false;

      const meta = entry.meta || DEFAULT_SPRITE_META;
      const fw = Number(meta.frameWidth || 48);
      const fh = Number(meta.frameHeight || 48);
      const row = Number((meta.stateRows && meta.stateRows[state]) ?? 0);
      const cols = Math.max(1, Number(meta.framesPerRow || 4));
      const frameIdx = state === 'PUNCH' || state === 'KICK'
        ? (cfg.attackPhase === 'windup' ? 0 : (cfg.attackPhase === 'recovery' ? Math.min(2, cols - 1) : Math.min(1, cols - 1)))
        : (Math.floor(animT * 8) % cols);

      ctx.drawImage(
        entry.image,
        frameIdx * fw,
        row * fh,
        fw,
        fh,
        -this.anchorX,
        -this.anchorY,
        this.gridSize,
        this.gridSize
      );
      return true;
    }

    render(ctx, cfg = {}) {
      if (!ctx) return;
      const {
        x = 0,
        y = 0,
        scale = 3.2,
        animT = 0
      } = cfg;
      const facing = Number(cfg.facing ?? cfg.dir ?? 1) < 0 ? -1 : 1;
      const state = this.resolveState(cfg);
      const tired = Boolean(cfg.isExhausted || (cfg.hpPct !== undefined && cfg.hpPct < 0.30));

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.translate(Math.round(x), Math.round(y));
      ctx.scale(facing * scale, scale);

      this._drawFloorAndAura(ctx, cfg, tired, scale);

      const drewSheet = this._drawSpriteSheetFrame(ctx, cfg, state, animT);
      if (!drewSheet && this._ensureOffscreenBuffers()) {
        this.bodyCtx.clearRect(0, 0, this.gridSize, this.gridSize);
        this.outlineCtx.clearRect(0, 0, this.gridSize, this.gridSize);
        this._drawChibiParts(this.bodyCtx, cfg, state, animT);
        this._applyPixelOutlineAndHurt(Boolean(cfg.isHurt || state === 'HIT'));
        ctx.drawImage(this.outlineCanvas, -this.anchorX, -this.anchorY);
      }

      this._drawPostEffects(ctx, cfg, state, animT);
      ctx.restore();
    }
  }

  const defaultChibiRenderer = new ChibiFighterRenderer();

  function drawPixelFighter(ctx, cfg = {}) {
    return defaultChibiRenderer.render(ctx, cfg);
  }

  window.ArenaSprites = {
    SKIN_COLORS,
    SHORT_STYLES,
    ChibiFighterRenderer,
    drawPixelFighter
  };
})();
