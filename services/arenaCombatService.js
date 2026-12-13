const crypto = require('crypto');
const pool = require('../db/connection');
const rpgEvaluationService = require('./rpgEvaluationService');

const ARENA_URL = '/arena-muay-thai/';
const CACHE_TTL_MS = 15000;
const MATCH_SESSION_TTL_MS = 20 * 60 * 1000;
const REVENGE_WIN_BONUS_POINTS = 4;

const DEFAULT_ARENA_CONFIG = {
    arena_ativo: true,
    limite_diario_lutas: 10,
    limite_lutas_por_oponente_dia: 1,
    permitir_sparring_ia: true,
    exigir_avaliacao_rpg: false,
    permitir_desafiar_sem_avaliacao: true,
    exigir_checkin_dias: 0,
    periodo_ranking_dias: 30,
    boss_ativo: true,
    boss_nome: 'Mestre Sombra — Desafio da Semana',
    boss_nivel: 15
};

const ARCHETYPE_SPECIALS = {
    tanque_de_pressao: {
        id: 'flying_knee',
        nome: 'Joelhada Voadora',
        nome_curto: 'VOADORA',
        descricao: 'Salta e dispara uma joelhada explosiva com alto poder de quebra de guarda.',
        cor: '#ef4444'
    },
    velocista_francoatirador: {
        id: 'blitz_combo',
        nome: 'Sequência Relâmpago',
        nome_curto: 'RELÂMPAGO',
        descricao: 'Rajada veloz de Jab + Direto + High Kick em fração de segundo.',
        cor: '#22c55e'
    },
    explosao_pura: {
        id: 'blitz_combo',
        nome: 'Sequência Relâmpago',
        nome_curto: 'RELÂMPAGO',
        descricao: 'Rajada veloz de Jab + Direto + High Kick em fração de segundo.',
        cor: '#fb7185'
    },
    estrategista_cirurgico: {
        id: 'spinning_elbow',
        nome: 'Cotovelada Giratória',
        nome_curto: 'GIRATÓRIA',
        descricao: 'Gira o quadril e corta a guarda rival com +15% de chance crítica.',
        cor: '#a855f7'
    },
    contra_atacante_fantasma: {
        id: 'spinning_elbow',
        nome: 'Cotovelada Giratória',
        nome_curto: 'GIRATÓRIA',
        descricao: 'Gira o quadril e corta a guarda rival com +15% de chance crítica.',
        cor: '#38bdf8'
    },
    controlador_de_clinch: {
        id: 'clinch_sweep',
        nome: 'Clinch + Queda',
        nome_curto: 'CLINCH+QUEDA',
        descricao: 'Trava a nuca, aplica joelhada pesada e derruba o oponente (atordoa).',
        cor: '#f97316'
    },
    default: {
        id: 'tiger_strike',
        nome: 'Golpe do Tigre',
        nome_curto: 'TIGRE',
        descricao: 'Avanço poderoso do Muay Thai clássico com impacto de campeão.',
        cor: '#ffe34d'
    }
};

const RPG_RANK_ORDER = { D: 1, C: 2, B: 3, A: 4, S: 5 };
const RPG_RANK_ATTR_BONUS_PER_TIER = 5;
const GRADUACAO_ATTR_BONUS_PER_LEVEL = 5;

const GRADUATION_SPECIAL_COMBOS = [
    {
        id: 'combo_grad_2',
        grau_minimo: 2,
        nome: 'Sequência 1-2-Chute',
        nome_curto: '1-2-CHUTE',
        descricao: 'Combo especial da 2ª graduação: Jab + Direto + Chute Circular explosivo.',
        sequencia_label: 'Jab → Direto → Chute',
        cor: '#facc15',
        origem: 'graduacao',
        hits: ['jab', 'cross', 'kick'],
        totalDmgMult: 1.08,
        guardBreakBonus: 1.1
    },
    {
        id: 'combo_grad_3',
        grau_minimo: 3,
        nome: 'Fúria do Joelho',
        nome_curto: 'FÚRIA JOELHO',
        descricao: 'Combo especial da 3ª graduação: Direto + Joelhada + Chute Alto na cabeça.',
        sequencia_label: 'Direto → Joelho → Chute Alto',
        cor: '#fb923c',
        origem: 'graduacao',
        hits: ['cross', 'knee', 'high_kick'],
        totalDmgMult: 1.12,
        guardBreakBonus: 1.2
    },
    {
        id: 'combo_grad_4',
        grau_minimo: 4,
        nome: 'Tempestade 8 Armas',
        nome_curto: '8 ARMAS',
        descricao: 'Combo especial da 4ª graduação: Soco, Cotovelo Curto, Cotovelada Giratória e Chute.',
        sequencia_label: 'Soco → Cotovelo → Giratória → Chute',
        cor: '#f97316',
        origem: 'graduacao',
        hits: ['jab', 'elbow', 'spinning_elbow', 'kick'],
        totalDmgMult: 1.16,
        extraCrit: 0.12,
        guardBreakBonus: 1.15
    },
    {
        id: 'combo_grad_5',
        grau_minimo: 5,
        nome: 'Maestria do Clinch',
        nome_curto: 'CLINCH PRO',
        descricao: 'Combo especial da 5ª graduação: pressão contínua de Joelho, Cotovelo e Chute Alto com atordoamento.',
        sequencia_label: 'Joelho → Cotovelo → Joelho → Chute Alto',
        cor: '#22c55e',
        origem: 'graduacao',
        hits: ['knee', 'elbow', 'knee', 'high_kick'],
        totalDmgMult: 1.20,
        guardBreakBonus: 1.25,
        stunFinal: 0.65
    },
    {
        id: 'combo_grad_6',
        grau_minimo: 6,
        nome: 'Furacão Circular',
        nome_curto: 'FURACÃO',
        descricao: 'Combo especial da 6ª graduação: Teep, Direto, Chute Alto e Joelhada Voadora.',
        sequencia_label: 'Teep → Direto → Chute Alto → Voadora',
        cor: '#38bdf8',
        origem: 'graduacao',
        hits: ['teep', 'cross', 'high_kick', 'flying_knee'],
        totalDmgMult: 1.23,
        guardBreakBonus: 1.25
    },
    {
        id: 'combo_grad_7',
        grau_minimo: 7,
        nome: 'Lâmina Sok Klab',
        nome_curto: 'SOK KLAB',
        descricao: 'Combo especial da 7ª graduação: sequência de 5 impactos com cotovelo giratório crítico.',
        sequencia_label: 'Jab → Direto → Cotovelo → Giratória → Chute Alto',
        cor: '#818cf8',
        origem: 'graduacao',
        hits: ['jab', 'cross', 'elbow', 'spinning_elbow', 'high_kick'],
        totalDmgMult: 1.26,
        extraCrit: 0.18,
        guardBreakBonus: 1.2
    },
    {
        id: 'combo_grad_8',
        grau_minimo: 8,
        nome: 'Trovão de Bangkok',
        nome_curto: 'BANGKOK',
        descricao: 'Combo especial da 8ª graduação: combinação pesada de 5 golpes finalizada com Golpe do Tigre.',
        sequencia_label: 'Direto → Chute → Joelho → Voadora → Tigre',
        cor: '#a855f7',
        origem: 'graduacao',
        hits: ['cross', 'kick', 'knee', 'flying_knee', 'special'],
        totalDmgMult: 1.29,
        guardBreakBonus: 1.35
    },
    {
        id: 'combo_grad_9',
        grau_minimo: 9,
        nome: 'Dança do Dragão',
        nome_curto: 'DRAGÃO',
        descricao: 'Combo especial da 9ª graduação: cadência relâmpago com giro e joelhada voadora.',
        sequencia_label: 'Teep → Jab → Direto → Giratória → Voadora',
        cor: '#ec4899',
        origem: 'graduacao',
        hits: ['teep', 'jab', 'cross', 'spinning_elbow', 'flying_knee'],
        totalDmgMult: 1.32,
        windupFactor: 0.8,
        extraCrit: 0.15
    },
    {
        id: 'combo_grad_10',
        grau_minimo: 10,
        nome: 'Oito Armas Supremas',
        nome_curto: 'SUPREMO',
        descricao: 'Combo especial da 10ª graduação: todas as armas do Muay Thai em 6 impactos demolidores.',
        sequencia_label: 'Jab → Direto → Cotovelo → Joelho → Chute Alto → Voadora',
        cor: '#ef4444',
        origem: 'graduacao',
        hits: ['jab', 'cross', 'elbow', 'knee', 'high_kick', 'flying_knee'],
        totalDmgMult: 1.35,
        guardBreakBonus: 1.4,
        stunFinal: 0.7
    },
    {
        id: 'combo_grad_11',
        grau_minimo: 11,
        nome: 'Lenda do Lumpinee',
        nome_curto: 'LUMPINEE',
        descricao: 'Combo especial de Mestre: 6 golpes perfeitos com quebra máxima de guarda e atordoamento.',
        sequencia_label: 'Teep → Direto → Giratória → Joelho → Chute Alto → Tigre',
        cor: '#f5b800',
        origem: 'graduacao',
        hits: ['teep', 'cross', 'spinning_elbow', 'knee', 'high_kick', 'special'],
        totalDmgMult: 1.38,
        extraCrit: 0.2,
        guardBreakBonus: 1.45,
        stunFinal: 0.8
    }
];

const NOVICE_PILLARS = {
    inteligencia: 1,
    destreza: 1,
    agilidade: 1,
    forca: 1,
    vitalidade: 1
};

const PILLAR_TIPS = {
    inteligencia: 'Foque em leitura de jogo, controle de distância e contra-ataques nos treinos para elevar Inteligência (INT).',
    destreza: 'Trabalhe precisão, postura e bloqueios limpos com o professor para elevar Destreza (DES) e ganhar mais bloqueios perfeitos.',
    agilidade: 'Pratique deslocamento, tempo de reação e combinações rápidas no aparador para aumentar Agilidade (AGI).',
    forca: 'Invista em potência de golpes e isometria no saco de pancadas para subir Força (FOR) e quebrar a guarda rival.',
    vitalidade: 'Aumente seu fôlego nos rounds intensos e condicionamento para elevar Vitalidade (VIT) e ter mais HP na Arena.'
};

function toBoolFlag(value, fallback) {
    if (value === undefined || value === null) return Boolean(fallback);
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const str = String(value).trim().toLowerCase();
    if (['0', 'false', 'nao', 'não', 'off', 'no'].includes(str)) return false;
    if (['1', 'true', 'sim', 'on', 'yes'].includes(str)) return true;
    return Boolean(value);
}

function clampPillar(val, fallback = 1) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(20, Number(num.toFixed(2))));
}

function clampEffectivePillar(val, fallback = 1) {
    const num = Number(val);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(100, Number(num.toFixed(2))));
}

function getRpgRankAttributeBonus(rankCode) {
    const clean = String(rankCode || 'D').trim().toUpperCase();
    const order = RPG_RANK_ORDER[clean] || 1;
    return Math.max(0, order - 2) * RPG_RANK_ATTR_BONUS_PER_TIER;
}

function getGraduationAttributeBonus(graduacaoOrdem) {
    const parsed = parseInt(graduacaoOrdem, 10);
    const ordem = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    const gradSteps = Math.min(10, Math.max(0, ordem - 1));
    return gradSteps * GRADUACAO_ATTR_BONUS_PER_LEVEL;
}

function resolveGraduationSpecialCombos(graduacaoOrdem) {
    const parsed = parseInt(graduacaoOrdem, 10);
    const ordem = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    const extraCount = Math.min(GRADUATION_SPECIAL_COMBOS.length, Math.max(0, ordem - 1));
    return GRADUATION_SPECIAL_COMBOS.slice(0, extraCount).map(combo => ({
        ...combo,
        hits: Array.isArray(combo.hits) ? [...combo.hits] : []
    }));
}

function getBahiaDateIso(referenceDate = new Date()) {
    const dt = referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bahia',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(dt);
}

function getBahiaDayRange(referenceDate = new Date()) {
    const dateIso = getBahiaDateIso(referenceDate);
    return {
        dateIso,
        start: `${dateIso} 00:00:00`,
        end: `${dateIso} 23:59:59`
    };
}

function sanitizeBossName(rawName, fallback = DEFAULT_ARENA_CONFIG.boss_nome) {
    const cleaned = String(rawName || '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 60);
    return cleaned.length >= 3 ? cleaned : fallback;
}

function normalizeArenaConfig(payload = {}, current = DEFAULT_ARENA_CONFIG) {
    const base = current && typeof current === 'object' ? current : DEFAULT_ARENA_CONFIG;
    const arenaAtivo = toBoolFlag(payload.arena_ativo, base.arena_ativo);
    const parsedLimit = parseInt(payload.limite_diario_lutas ?? base.limite_diario_lutas ?? 10, 10);
    const limiteDiarioLutas = Number.isInteger(parsedLimit)
        ? Math.max(1, Math.min(50, parsedLimit))
        : DEFAULT_ARENA_CONFIG.limite_diario_lutas;
    const parsedPerOpponent = parseInt(
        payload.limite_lutas_por_oponente_dia ?? base.limite_lutas_por_oponente_dia ?? DEFAULT_ARENA_CONFIG.limite_lutas_por_oponente_dia,
        10
    );
    const limiteLutasPorOponenteDia = Number.isInteger(parsedPerOpponent)
        ? Math.max(0, Math.min(10, parsedPerOpponent))
        : DEFAULT_ARENA_CONFIG.limite_lutas_por_oponente_dia;
    const permitirSparringIa = toBoolFlag(
        payload.permitir_sparring_ia,
        base.permitir_sparring_ia ?? DEFAULT_ARENA_CONFIG.permitir_sparring_ia
    );
    const exigirAvaliacaoRpg = toBoolFlag(
        payload.exigir_avaliacao_rpg,
        base.exigir_avaliacao_rpg ?? DEFAULT_ARENA_CONFIG.exigir_avaliacao_rpg
    );
    const permitirDesafiarSemAvaliacao = toBoolFlag(
        payload.permitir_desafiar_sem_avaliacao,
        base.permitir_desafiar_sem_avaliacao ?? DEFAULT_ARENA_CONFIG.permitir_desafiar_sem_avaliacao
    );
    const parsedCheckinDays = parseInt(
        payload.exigir_checkin_dias ?? base.exigir_checkin_dias ?? DEFAULT_ARENA_CONFIG.exigir_checkin_dias,
        10
    );
    const exigirCheckinDias = Number.isInteger(parsedCheckinDays)
        ? Math.max(0, Math.min(30, parsedCheckinDays))
        : DEFAULT_ARENA_CONFIG.exigir_checkin_dias;
    const parsedRankingDays = parseInt(
        payload.periodo_ranking_dias ?? base.periodo_ranking_dias ?? DEFAULT_ARENA_CONFIG.periodo_ranking_dias,
        10
    );
    const periodoRankingDias = Number.isInteger(parsedRankingDays)
        ? Math.max(7, Math.min(90, parsedRankingDays))
        : DEFAULT_ARENA_CONFIG.periodo_ranking_dias;
    const bossAtivo = toBoolFlag(payload.boss_ativo, base.boss_ativo ?? DEFAULT_ARENA_CONFIG.boss_ativo);
    const bossNome = sanitizeBossName(
        payload.boss_nome !== undefined ? payload.boss_nome : (base.boss_nome || DEFAULT_ARENA_CONFIG.boss_nome),
        DEFAULT_ARENA_CONFIG.boss_nome
    );
    const parsedBossNivel = parseInt(payload.boss_nivel ?? base.boss_nivel ?? DEFAULT_ARENA_CONFIG.boss_nivel, 10);
    const bossNivel = Number.isInteger(parsedBossNivel)
        ? Math.max(10, Math.min(20, parsedBossNivel))
        : DEFAULT_ARENA_CONFIG.boss_nivel;

    return {
        arena_ativo: arenaAtivo,
        limite_diario_lutas: limiteDiarioLutas,
        limite_lutas_por_oponente_dia: limiteLutasPorOponenteDia,
        permitir_sparring_ia: permitirSparringIa,
        exigir_avaliacao_rpg: exigirAvaliacaoRpg,
        permitir_desafiar_sem_avaliacao: permitirDesafiarSemAvaliacao,
        exigir_checkin_dias: exigirCheckinDias,
        periodo_ranking_dias: periodoRankingDias,
        boss_ativo: bossAtivo,
        boss_nome: bossNome,
        boss_nivel: bossNivel
    };
}

/**
 * Avalia se o desafio atende todas as regras configuradas pelo administrador para a Arena 8-Bit.
 */
function evaluateChallengeEligibility({
    cfg,
    playerProfile,
    opponentProfile,
    oponenteTipo = 'aluno',
    lutasHojeTotal = 0,
    lutasHojeContraOponente = 0,
    hasRecentCheckin = true,
    isStaffPreview = false,
    hasPendingRevenge = false
} = {}) {
    if (!cfg || !cfg.arena_ativo) {
        return {
            allowed: false,
            status: 403,
            code: 'arena_desativada',
            error: 'A Arena 8-Bit está desativada pela administração.'
        };
    }

    if (oponenteTipo === 'sparring_ia' && cfg.permitir_sparring_ia === false) {
        return {
            allowed: false,
            status: 403,
            code: 'sparring_desativado',
            error: 'O modo Sparring IA está desativado pela administração.'
        };
    }

    if (oponenteTipo === 'boss_semanal' && cfg.boss_ativo === false) {
        return {
            allowed: false,
            status: 403,
            code: 'boss_desativado',
            error: 'O Desafio do Professor (Boss Semanal) está desativado no momento.'
        };
    }

    if (!isStaffPreview) {
        const reqDays = Number(cfg.exigir_checkin_dias || 0);
        if (reqDays > 0 && !hasRecentCheckin) {
            return {
                allowed: false,
                status: 403,
                code: 'checkin_obrigatorio',
                error: `Faça pelo menos 1 check-in presencial nos últimos ${reqDays} dia(s) para liberar lutas na Arena!`
            };
        }

        const totalLimit = Number(cfg.limite_diario_lutas || 10);
        if (Number(lutasHojeTotal || 0) >= totalLimit) {
            return {
                allowed: false,
                status: 429,
                code: 'limite_diario',
                error: `Limite diário de ${totalLimit} lutas atingido! Descanse e volte amanhã.`
            };
        }

        if (oponenteTipo === 'aluno') {
            if (cfg.exigir_avaliacao_rpg && !playerProfile?.avaliado_pelo_professor) {
                return {
                    allowed: false,
                    status: 403,
                    code: 'exige_avaliacao_rpg',
                    error: 'A academia exige Avaliação RPG do professor para desafiar colegas no PvP. Treine no Sparring IA!'
                };
            }

            if (cfg.permitir_desafiar_sem_avaliacao === false && !opponentProfile?.avaliado_pelo_professor) {
                return {
                    allowed: false,
                    status: 403,
                    code: 'oponente_sem_avaliacao_bloqueado',
                    error: 'A regra da academia não permite desafiar atletas sem Avaliação RPG.'
                };
            }

            const perOppLimit = Number(cfg.limite_lutas_por_oponente_dia ?? 1);
            if (perOppLimit > 0 && !hasPendingRevenge && Number(lutasHojeContraOponente || 0) >= perOppLimit) {
                return {
                    allowed: false,
                    status: 429,
                    code: 'limite_por_oponente_dia',
                    error: `Você já atingiu o limite de ${perOppLimit} luta(s) hoje contra este jogador. Desafie outro colega ou tente amanhã!`
                };
            }
        }
    }

    return { allowed: true };
}

/**
 * Classifica um desafio recebido contra o Lutador Fantasma do jogador,
 * cruzando com eventual luta posterior de resposta (revanche já realizada)
 * e normalizando o placar na perspectiva do jogador ("Você x Adversário").
 */
function classifyRevengeMatch(incomingMatch = {}, replyMatch = null) {
    const incomingId = Number(incomingMatch?.id || 0);
    const seusRounds = Number(incomingMatch?.rounds_oponente || 0);
    const adversarioRounds = Number(incomingMatch?.rounds_desafiante || 0);
    const placarSeu = `${seusRounds} x ${adversarioRounds}`;
    const voceVenceuFantasma = incomingMatch?.vencedor_lado === 'oponente';
    const vistoDb = Boolean(incomingMatch?.desafio_revanche_visto);

    const hasReply = Boolean(replyMatch && Number(replyMatch.id || 0) > incomingId);
    const respostaVenceu = hasReply ? replyMatch.vencedor_lado === 'desafiante' : null;
    const respostaPlacar = hasReply
        ? `${Number(replyMatch.rounds_desafiante || 0)} x ${Number(replyMatch.rounds_oponente || 0)}`
        : null;
    const respostaPartidaId = hasReply ? Number(replyMatch.id) : null;
    const respostaEm = hasReply ? (replyMatch.created_at || null) : null;

    let statusRevanche;
    let pendente;
    let bonusRevanche = 0;

    if (hasReply && respostaVenceu) {
        statusRevanche = 'vingada';
        pendente = false;
    } else if (hasReply && !respostaVenceu) {
        statusRevanche = 'respondida_derrota';
        pendente = false;
    } else if (!vistoDb && !voceVenceuFantasma) {
        statusRevanche = 'pendente_derrota';
        pendente = true;
        bonusRevanche = REVENGE_WIN_BONUS_POINTS;
    } else if (!vistoDb && voceVenceuFantasma) {
        statusRevanche = 'pendente_defesa';
        pendente = true;
        bonusRevanche = 0;
    } else {
        statusRevanche = 'vista';
        pendente = false;
        bonusRevanche = 0;
    }

    return {
        status_revanche: statusRevanche,
        pendente,
        bonus_revanche: bonusRevanche,
        voce_venceu_fantasma: voceVenceuFantasma,
        placar: placarSeu,
        resposta_venceu: respostaVenceu,
        resposta_placar: respostaPlacar,
        resposta_partida_id: respostaPartidaId,
        resposta_em: respostaEm
    };
}

function resolveArchetypeSpecial(arquetipo) {
    const archId = String(arquetipo?.id || '').trim().toLowerCase();
    const found = ARCHETYPE_SPECIALS[archId] || ARCHETYPE_SPECIALS.default;
    return {
        ...found,
        origem: 'arquetipo',
        nome_curto: found.nome_curto || String(found.nome || 'ESPECIAL').toUpperCase()
    };
}

/**
 * Converte a última avaliação RPG normalizada, graduação, presença e tarefas desafio em atributos reais,
 * aplicando +5 por Rank acima do C, +5 por graduação acima da inicial e +1 combo especial por graduação.
 */
function mapRpgToFighterStats(rpgNormalized = null, options = {}) {
    const isEvaluated = Boolean(rpgNormalized && rpgNormalized.is_rpg && rpgNormalized.pilares);
    const rawPilares = isEvaluated ? rpgNormalized.pilares : NOVICE_PILLARS;
    const emRitmoTreino = Boolean(options?.emRitmoTreino);
    const parsedGrad = parseInt(options?.graduacaoOrdem, 10);
    const graduacaoOrdem = Math.max(1, Math.min(12, Number.isFinite(parsedGrad) && parsedGrad > 0 ? parsedGrad : 1));
    const checkins30d = Math.max(0, parseInt(options?.checkins30d || 0, 10) || 0);
    const missoesConcluidas = Math.max(0, parseInt(options?.missoesConcluidas || 0, 10) || 0);

    const pilaresBase = {
        inteligencia: clampPillar(rawPilares.inteligencia, NOVICE_PILLARS.inteligencia),
        destreza: clampPillar(rawPilares.destreza, NOVICE_PILLARS.destreza),
        agilidade: clampPillar(rawPilares.agilidade, NOVICE_PILLARS.agilidade),
        forca: clampPillar(rawPilares.forca, NOVICE_PILLARS.forca),
        vitalidade: clampPillar(rawPilares.vitalidade, NOVICE_PILLARS.vitalidade)
    };

    const scoreTotal = isEvaluated && Number.isFinite(Number(rpgNormalized.score_total))
        ? Number(rpgNormalized.score_total)
        : Number((pilaresBase.vitalidade + pilaresBase.forca + pilaresBase.agilidade + pilaresBase.destreza + pilaresBase.inteligencia).toFixed(2));

    const rankInfo = rpgEvaluationService.classifyRpgRank(scoreTotal);
    const resolvedRank = isEvaluated && (rpgNormalized.rank_combate || rpgNormalized.rank)
        ? String(rpgNormalized.rank_combate || rpgNormalized.rank).trim().toUpperCase()
        : rankInfo.codigo;
    const arquetipo = isEvaluated && rpgNormalized.arquetipo
        ? rpgNormalized.arquetipo
        : rpgEvaluationService.computeFighterArchetype(pilaresBase, scoreTotal);

    // 1. Bônus de Atributos por Rank do RPG: +5 por nível acima do Rank C (B:+5, A:+10, S:+15)
    const rankAttrBonus = getRpgRankAttributeBonus(resolvedRank);

    // 2. Bônus de Atributos & Habilidades por Graduação (Prajied): +5 por graduação acima + 1 combo especial extra
    const gradSteps = Math.min(10, Math.max(0, graduacaoOrdem - 1));
    const gradAttrBonus = getGraduationAttributeBonus(graduacaoOrdem);
    const gradHpBonus = gradSteps * 2;
    const gradDamageBonus = gradSteps * 0.01;
    const gradParryBonusMs = gradSteps * 3;
    const combosEspeciaisGraduacao = resolveGraduationSpecialCombos(graduacaoOrdem);

    const pilares = {
        inteligencia: clampEffectivePillar(pilaresBase.inteligencia + rankAttrBonus + gradAttrBonus, NOVICE_PILLARS.inteligencia),
        destreza: clampEffectivePillar(pilaresBase.destreza + rankAttrBonus + gradAttrBonus, NOVICE_PILLARS.destreza),
        agilidade: clampEffectivePillar(pilaresBase.agilidade + rankAttrBonus + gradAttrBonus, NOVICE_PILLARS.agilidade),
        forca: clampEffectivePillar(pilaresBase.forca + rankAttrBonus + gradAttrBonus, NOVICE_PILLARS.forca),
        vitalidade: clampEffectivePillar(pilaresBase.vitalidade + rankAttrBonus + gradAttrBonus, NOVICE_PILLARS.vitalidade)
    };

    const vit = pilares.vitalidade;
    const forca = pilares.forca;
    const agi = pilares.agilidade;
    const des = pilares.destreza;
    const intel = pilares.inteligencia;

    // 3. Vantagem por Presença em Aula: +5% regen fôlego recente e até +12 fôlego máximo (30d)
    const staminaPresencaBonus = Math.min(12, Math.floor(checkins30d / 4) * 2);

    // 4. Vantagem por Tarefas Desafio (Missões): até +20% carga especial e +5% crítico
    const missaoSteps = Math.min(10, missoesConcluidas);
    const missaoSpecialBonus = missaoSteps * 0.02;
    const missaoCritBonus = missaoSteps * 0.005;

    const especialAssinatura = resolveArchetypeSpecial(arquetipo);
    const especiaisDisponiveis = [especialAssinatura, ...combosEspeciaisGraduacao];
    const baseStaminaRegen = 18 + Math.min(30, vit * 0.35);
    const staminaRegen = Number((emRitmoTreino ? baseStaminaRegen * 1.05 : baseStaminaRegen).toFixed(2));

    return {
        avaliado_pelo_professor: isEvaluated,
        pilares_base: pilaresBase,
        pilares,
        atributo_bonus_rank: rankAttrBonus,
        atributo_bonus_graduacao: gradAttrBonus,
        score_total: scoreTotal,
        rank: resolvedRank,
        rank_titulo: isEvaluated && rpgNormalized.rank_titulo ? rpgNormalized.rank_titulo : rankInfo.titulo,
        arquetipo,
        especial_assinatura: especialAssinatura,
        combos_especiais_graduacao: combosEspeciaisGraduacao,
        especiais_disponiveis: especiaisDisponiveis,
        em_ritmo_treino: emRitmoTreino,
        bonus_ritmo_label: emRitmoTreino ? '🔥 Em Ritmo de Treino (+5% Fôlego)' : null,
        bonus_evolucao: {
            ranking_rpg: {
                rank: resolvedRank,
                atributos_bonus: rankAttrBonus
            },
            graduacao: {
                ordem: graduacaoOrdem,
                atributos_bonus: gradAttrBonus,
                combos_extras: combosEspeciaisGraduacao.length,
                hp_bonus: gradHpBonus,
                dano_bonus_pct: Math.round(gradDamageBonus * 100),
                parry_bonus_ms: gradParryBonusMs
            },
            presenca: {
                em_ritmo_treino: emRitmoTreino,
                checkins_30d: checkins30d,
                regen_bonus_pct: emRitmoTreino ? 5 : 0,
                stamina_bonus: staminaPresencaBonus
            },
            missoes: {
                concluidas: missoesConcluidas,
                especial_bonus_pct: Math.round(missaoSpecialBonus * 100),
                crit_bonus_pct: Number((missaoCritBonus * 100).toFixed(1))
            }
        },
        combat_stats: {
            maxHp: Math.round(100 + vit * 2.0 + gradHpBonus),
            maxStamina: Math.round(100 + vit * 1.2 + staminaPresencaBonus),
            staminaRegen,
            damageMult: Number(Math.min(2.15, 1.0 + forca * 0.012 + gradDamageBonus).toFixed(3)),
            guardBreakMult: Number(Math.min(2.2, 1.0 + forca * 0.014 + gradDamageBonus * 0.5).toFixed(3)),
            moveSpeedMult: Number(Math.min(1.55, 1.0 + agi * 0.0065).toFixed(3)),
            cooldownScale: Number(Math.max(0.62, 1.0 - agi * 0.0045).toFixed(3)),
            critChance: Number(Math.min(0.45, 0.05 + des * 0.004 + missaoCritBonus).toFixed(4)),
            parryWindowMs: Math.min(280, Math.round(110 + des * 1.8 + gradParryBonusMs)),
            counterBonus: Number(Math.min(0.65, 0.10 + intel * 0.006).toFixed(4)),
            specialChargeMult: Number(Math.min(2.0, 1.0 + intel * 0.01 + missaoSpecialBonus).toFixed(3)),
            telegraphBonusMs: Math.min(240, Math.round(40 + intel * 2.2))
        }
    };
}

/**
 * Calcula o poder efetivo de um lutador considerando avaliação RPG, Rank e graduação.
 */
function computeFighterPower(profile = null) {
    const gradBonus = Math.max(0, Math.min(10, Number(profile?.prajied_ordem || 1) - 1));
    const p = profile?.pilares || {};
    const pillarsSum = Number(p.forca || 1) + Number(p.agilidade || 1) + Number(p.destreza || 1) + Number(p.vitalidade || 1) + Number(p.inteligencia || 1);
    if (!profile || !profile.avaliado_pelo_professor) {
        return Math.round(Math.max(5, Math.min(200, pillarsSum * 0.45 + gradBonus * 1.5)));
    }
    return Math.round(Math.max(5, Math.min(220, pillarsSum * 0.45 + 10 + gradBonus)));
}

/**
 * Calcula pontuação justa no Ranking ponderada pela avaliação RPG e nível relativo do oponente.
 */
function calculateMatchRankingPoints(playerProfile, opponentProfile, venceu, options = {}) {
    const oponenteTipo = options?.oponenteTipo || 'aluno';
    const poder_jogador = computeFighterPower(playerProfile);
    const poder_oponente = computeFighterPower(opponentProfile);

    if (oponenteTipo !== 'aluno') {
        return {
            pontos_desafiante: 0,
            pontos_oponente: 0,
            categoria: 'treino',
            motivo: 'Partida contra IA/Boss não pontua no ranking PvP.',
            poder_jogador,
            poder_oponente
        };
    }

    const playerEval = Boolean(playerProfile?.avaliado_pelo_professor);
    const oppEval = Boolean(opponentProfile?.avaliado_pelo_professor);

    if (venceu === true) {
        let pts;
        let categoria;
        let motivo;

        if (!oppEval) {
            if (playerEval) {
                pts = 4;
                categoria = 'oponente_sem_avaliacao';
                motivo = 'Oponente sem avaliação RPG — pontuação reduzida (+4 pts). Desafie atletas avaliados para subir mais rápido!';
            } else {
                pts = 8;
                categoria = 'novato_vs_novato';
                motivo = 'Vitória entre atletas sem avaliação RPG (+8 pts). Faça sua avaliação RPG para disputar mais pontos!';
            }
        } else {
            const diff = poder_oponente - poder_jogador;
            pts = Math.round(Math.max(6, Math.min(30, 16 + diff * 0.25)));
            if (!playerEval) {
                pts = Math.min(30, Math.max(24, pts));
            }
            if (diff <= -8) {
                categoria = 'oponente_mais_fraco';
                motivo = `Vitória contra oponente de nível menor — pontuação ajustada (+${pts} pts).`;
            } else if (diff < 8) {
                categoria = 'equilibrado';
                motivo = `Vitória em duelo equilibrado (+${pts} pts).`;
            } else if (diff < 25) {
                categoria = 'oponente_mais_forte';
                motivo = `Grande vitória contra oponente mais forte! (+${pts} pts)`;
            } else {
                categoria = 'zebra_epica';
                motivo = `Vitória épica contra adversário muito mais forte! (+${pts} pts)`;
            }
        }

        return {
            pontos_desafiante: pts,
            pontos_oponente: 0,
            categoria,
            motivo,
            poder_jogador,
            poder_oponente
        };
    }

    const reverseDiff = poder_jogador - poder_oponente;
    const ghostPts = !playerEval
        ? (oppEval ? 2 : 4)
        : Math.round(Math.max(3, Math.min(15, (16 + reverseDiff * 0.25) * 0.5)));

    return {
        pontos_desafiante: 0,
        pontos_oponente: ghostPts,
        categoria: 'derrota',
        motivo: 'Derrota não retira pontos! Evolua no tatame e peça revanche.',
        poder_jogador,
        poder_oponente
    };
}

/**
 * Deriva comportamento da IA "Lutador Fantasma" com base nos pilares e arquétipo reais do colega.
 */
function deriveAiProfile(fighterProfile = {}) {
    const pilares = fighterProfile.pilares || NOVICE_PILLARS;
    const archId = String(fighterProfile.arquetipo?.id || '').toLowerCase();

    const forcaNorm = Math.min(1, clampEffectivePillar(pilares.forca) / 45);
    const agiNorm = Math.min(1, clampEffectivePillar(pilares.agilidade) / 45);
    const desNorm = Math.min(1, clampEffectivePillar(pilares.destreza) / 45);
    const vitNorm = Math.min(1, clampEffectivePillar(pilares.vitalidade) / 45);
    const intNorm = Math.min(1, clampEffectivePillar(pilares.inteligencia) / 45);

    let aggression = 0.45 + (forcaNorm * 0.22) + (agiNorm * 0.14) - (intNorm * 0.08);
    let guardRate = 0.22 + (desNorm * 0.20) + (vitNorm * 0.14);
    let parryRate = 0.06 + (desNorm * 0.12) + (intNorm * 0.10);
    let kickBias = 0.32 + (forcaNorm * 0.14) + (vitNorm * 0.08);
    let kneeBias = 0.20 + (forcaNorm * 0.14);
    let specialRate = 0.35 + (intNorm * 0.25);
    let reactionMs = Math.round(370 - (agiNorm * 95) - (intNorm * 65));
    let estiloLabel = 'Equilibrado do Tatame';

    if (archId.includes('tanque') || archId.includes('forca+vitalidade')) {
        aggression += 0.12;
        guardRate += 0.10;
        kneeBias += 0.15;
        estiloLabel = 'Pressão e Clinch Pesado';
    } else if (archId.includes('estrategista') || archId.includes('destreza+inteligencia')) {
        guardRate += 0.12;
        parryRate += 0.10;
        aggression -= 0.06;
        estiloLabel = 'Contra-Ataque Tático';
    } else if (archId.includes('sniper') || archId.includes('agilidade+destreza')) {
        aggression += 0.06;
        kickBias += 0.08;
        reactionMs -= 25;
        estiloLabel = 'Velocidade e Precisão';
    } else if (archId.includes('relampago') || archId.includes('agilidade')) {
        aggression += 0.10;
        reactionMs -= 30;
        estiloLabel = 'Ritmo Acelerado';
    }

    const clamp01 = (v, min = 0.05, max = 0.92) => Number(Math.max(min, Math.min(max, v)).toFixed(3));

    return {
        estilo_label: estiloLabel,
        aggression: clamp01(aggression, 0.25, 0.88),
        guardRate: clamp01(guardRate, 0.15, 0.72),
        parryRate: clamp01(parryRate, 0.04, 0.42),
        kickBias: clamp01(kickBias, 0.20, 0.65),
        kneeBias: clamp01(kneeBias, 0.12, 0.55),
        specialRate: clamp01(specialRate, 0.25, 0.90),
        reactionMs: Math.max(140, Math.min(440, Math.round(reactionMs)))
    };
}

/**
 * Gera dica construtiva pós-luta conectada aos pilares reais avaliados pelo professor.
 */
function generateTrainingTip(playerProfile = {}, opponentProfile = {}, won = false) {
    const pPilares = playerProfile.pilares || NOVICE_PILLARS;
    const oPilares = opponentProfile.pilares || NOVICE_PILLARS;

    if (!playerProfile.avaliado_pelo_professor) {
        return 'Você lutou com a ficha inicial de Novato (1/20 em cada atributo). Peça ao seu professor uma Avaliação RPG no tatame para desbloquear sua força, agilidade e precisão reais!';
    }

    const pillarNames = {
        inteligencia: 'Inteligência (INT)',
        destreza: 'Destreza (DES)',
        agilidade: 'Agilidade (AGI)',
        forca: 'Força (FOR)',
        vitalidade: 'Vitalidade (VIT)'
    };

    let worstDiff = -Infinity;
    let worstKey = null;
    let lowestKey = 'vitalidade';
    let lowestVal = Infinity;

    for (const key of Object.keys(pillarNames)) {
        const pv = clampEffectivePillar(pPilares[key]);
        const ov = clampEffectivePillar(oPilares[key]);
        const diff = ov - pv;
        if (diff > worstDiff) {
            worstDiff = diff;
            worstKey = key;
        }
        if (pv < lowestVal) {
            lowestVal = pv;
            lowestKey = key;
        }
    }

    if (!won && worstKey && worstDiff >= 1.5) {
        return `Seu adversário teve vantagem em ${pillarNames[worstKey]} (${clampEffectivePillar(oPilares[worstKey]).toFixed(1)} vs ${clampEffectivePillar(pPilares[worstKey]).toFixed(1)}). ${PILLAR_TIPS[worstKey]}`;
    }

    if (won) {
        return `Boa vitória usando técnica e leitura! Para evoluir ainda mais na próxima avaliação do professor: ${PILLAR_TIPS[lowestKey]}`;
    }

    return PILLAR_TIPS[lowestKey];
}

function resolveWikiRecommendation(playerProfile = {}, opponentProfile = {}, won = false) {
    if (!playerProfile.avaliado_pelo_professor) {
        return {
            pilar: 'evolucao',
            secao: 'evolucao',
            titulo: 'Ver Guia da Arena: Como Jogar, Combos e Evoluir seu Lutador',
            foco: 'Evolução & Combos da Arena',
            url: '/arena-muay-thai/guia.html#evolucao'
        };
    }

    const pPilares = playerProfile.pilares || NOVICE_PILLARS;
    const oPilares = opponentProfile.pilares || NOVICE_PILLARS;
    const focusMap = {
        inteligencia: { titulo: 'Guia da Arena: Teep, Counter Hit & Leitura Tática', foco: 'Inteligência (INT)', secao: 'combos' },
        destreza: { titulo: 'Guia da Arena: Parry Perfeito & Check de Canela', foco: 'Destreza (DES)', secao: 'combos' },
        agilidade: { titulo: 'Guia da Arena: Combos (J-J-K) & Esquiva Rápida', foco: 'Agilidade (AGI)', secao: 'combos' },
        forca: { titulo: 'Guia da Arena: Chute Alto, Cotovelada & Mini-Clinch', foco: 'Força (FOR)', secao: 'combos' },
        vitalidade: { titulo: 'Guia da Arena: Fôlego, Check-ins & Missões', foco: 'Vitalidade (VIT)', secao: 'evolucao' }
    };

    let targetKey = 'destreza';
    let worstGap = -Infinity;
    let lowestVal = Infinity;

    for (const key of Object.keys(focusMap)) {
        const pv = clampEffectivePillar(pPilares[key]);
        const ov = clampEffectivePillar(oPilares[key]);
        if (!won && (ov - pv) > worstGap) {
            worstGap = ov - pv;
            targetKey = key;
        } else if (won && pv < lowestVal) {
            lowestVal = pv;
            targetKey = key;
        }
    }

    const picked = focusMap[targetKey] || focusMap.destreza;
    return {
        pilar: targetKey,
        secao: picked.secao,
        titulo: picked.titulo,
        foco: picked.foco,
        url: `/arena-muay-thai/guia.html#${picked.secao}`
    };
}

const resolveArenaGuideRecommendation = resolveWikiRecommendation;

/**
 * Valida telemetria e placar enviados ao finalizar uma partida na Arena.
 */
function validateMatchResultPayload(payload = {}, pendingSession = null) {
    if (!pendingSession) {
        return { valid: false, error: 'Sessão de combate inválida, expirada ou já encerrada.' };
    }

    const token = typeof payload.match_token === 'string' ? payload.match_token.trim() : '';
    if (!token || token !== pendingSession.match_token) {
        return { valid: false, error: 'Token de combate inválido.' };
    }

    const roundsVencidos = parseInt(payload.rounds_vencidos, 10);
    const roundsPerdidos = parseInt(payload.rounds_perdidos, 10);
    if (!Number.isInteger(roundsVencidos) || !Number.isInteger(roundsPerdidos)) {
        return { valid: false, error: 'Placar de rounds inválido.' };
    }
    if (roundsVencidos < 0 || roundsVencidos > 2 || roundsPerdidos < 0 || roundsPerdidos > 2) {
        return { valid: false, error: 'Quantidade de rounds fora do limite permitido (0 a 2).' };
    }
    if ((roundsVencidos === 2 && roundsPerdidos === 2) || (roundsVencidos < 2 && roundsPerdidos < 2)) {
        return { valid: false, error: 'A luta deve encerrar quando um lutador vencer 2 rounds.' };
    }

    const duracao = parseInt(payload.duracao_segundos, 10);
    if (!Number.isInteger(duracao) || duracao < 4 || duracao > 600) {
        return { valid: false, error: 'Duração da partida fora dos limites válidos (4s a 600s).' };
    }

    const sanitizeInt = (v, max) => {
        const n = parseInt(v ?? 0, 10);
        if (!Number.isInteger(n) || n < 0) return 0;
        return Math.min(max, n);
    };

    const parries = sanitizeInt(payload.parries, 80);
    const checks = sanitizeInt(payload.checks, 500);
    const combos = sanitizeInt(payload.combos, 500);
    const counters = sanitizeInt(payload.counters, 500);
    const dodges = sanitizeInt(payload.dodges, 500);
    const perfectRounds = sanitizeInt(payload.perfect_rounds, 2);
    const socos = sanitizeInt(payload.socos, 500);
    const chutes = sanitizeInt(payload.chutes, 500);
    const joelhos = sanitizeInt(payload.joelhos, 500);
    const clinch = sanitizeInt(payload.clinch, 200);
    const criticos = sanitizeInt(payload.criticos, 120);
    const especiaisUsados = sanitizeInt(payload.especiais_usados, 20);
    const danoCausado = sanitizeInt(payload.dano_causado, 900);

    const vencedorLado = roundsVencidos === 2 ? 'desafiante' : 'oponente';

    return {
        valid: true,
        data: {
            vencedor_lado: vencedorLado,
            venceu: vencedorLado === 'desafiante',
            rounds_desafiante: roundsVencidos,
            rounds_oponente: roundsPerdidos,
            duracao_segundos: duracao,
            parries,
            checks,
            combos,
            counters,
            dodges,
            perfect_rounds: perfectRounds,
            socos,
            chutes,
            joelhos,
            clinch,
            criticos,
            especiais_usados: especiaisUsados,
            dano_causado: danoCausado
        }
    };
}

class ArenaCombatService {
    constructor() {
        this.tablesEnsured = false;
        this.cache = null;
        this.cacheAt = 0;
        this.pendingMatches = new Map();
        this.recentResults = new Map();
    }

    invalidateCache() {
        this.cache = null;
        this.cacheAt = 0;
    }

    async ensureTables() {
        if (this.tablesEnsured) return;
        await pool.query(`
            CREATE TABLE IF NOT EXISTS configuracoes_arena (
                id INT UNSIGNED PRIMARY KEY DEFAULT 1,
                arena_ativo TINYINT(1) NOT NULL DEFAULT 1,
                limite_diario_lutas INT UNSIGNED NOT NULL DEFAULT 10,
                limite_lutas_por_oponente_dia TINYINT UNSIGNED NOT NULL DEFAULT 1,
                permitir_sparring_ia TINYINT(1) NOT NULL DEFAULT 1,
                exigir_avaliacao_rpg TINYINT(1) NOT NULL DEFAULT 0,
                permitir_desafiar_sem_avaliacao TINYINT(1) NOT NULL DEFAULT 1,
                exigir_checkin_dias TINYINT UNSIGNED NOT NULL DEFAULT 0,
                periodo_ranking_dias TINYINT UNSIGNED NOT NULL DEFAULT 30,
                boss_ativo TINYINT(1) NOT NULL DEFAULT 1,
                boss_nome VARCHAR(80) NOT NULL DEFAULT 'Mestre Sombra — Desafio da Semana',
                boss_nivel TINYINT UNSIGNED NOT NULL DEFAULT 15,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_preferencias_aluno (
                aluno_id BIGINT UNSIGNED PRIMARY KEY,
                aceitar_desafios TINYINT(1) NOT NULL DEFAULT 1,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_partidas (
                id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
                desafiante_id BIGINT UNSIGNED NOT NULL,
                oponente_id BIGINT UNSIGNED NULL,
                oponente_tipo ENUM('aluno', 'sparring_ia', 'boss_semanal', 'torre') NOT NULL DEFAULT 'aluno',
                vencedor_lado ENUM('desafiante', 'oponente') NOT NULL,
                rounds_desafiante TINYINT UNSIGNED NOT NULL,
                rounds_oponente TINYINT UNSIGNED NOT NULL,
                duracao_segundos SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                parries SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                criticos SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                especiais_usados SMALLINT UNSIGNED NOT NULL DEFAULT 0,
                dano_causado INT UNSIGNED NOT NULL DEFAULT 0,
                pontos_desafiante SMALLINT NULL DEFAULT NULL,
                pontos_oponente SMALLINT NULL DEFAULT NULL,
                desafio_revanche_visto TINYINT(1) NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_arena_desafiante_data (desafiante_id, created_at),
                INDEX idx_arena_oponente_revanche (oponente_id, desafio_revanche_visto, created_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS arena_match_sessions (
                match_token VARCHAR(64) PRIMARY KEY,
                desafiante_id BIGINT UNSIGNED NOT NULL,
                session_json MEDIUMTEXT NOT NULL,
                consumed_at TIMESTAMP NULL DEFAULT NULL,
                result_json MEDIUMTEXT NULL DEFAULT NULL,
                expires_at DATETIME NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_arena_ms_exp (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
        `);
        try {
            const [cols] = await pool.query(`
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'configuracoes_arena'
            `);
            const existingCols = new Set(cols.map(c => c.COLUMN_NAME));
            if (!existingCols.has('limite_lutas_por_oponente_dia')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN limite_lutas_por_oponente_dia TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER limite_diario_lutas');
            }
            if (!existingCols.has('permitir_sparring_ia')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN permitir_sparring_ia TINYINT(1) NOT NULL DEFAULT 1 AFTER limite_lutas_por_oponente_dia');
            }
            if (!existingCols.has('exigir_avaliacao_rpg')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN exigir_avaliacao_rpg TINYINT(1) NOT NULL DEFAULT 0 AFTER permitir_sparring_ia');
            }
            if (!existingCols.has('permitir_desafiar_sem_avaliacao')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN permitir_desafiar_sem_avaliacao TINYINT(1) NOT NULL DEFAULT 1 AFTER exigir_avaliacao_rpg');
            }
            if (!existingCols.has('exigir_checkin_dias')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN exigir_checkin_dias TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER permitir_desafiar_sem_avaliacao');
            }
            if (!existingCols.has('periodo_ranking_dias')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN periodo_ranking_dias TINYINT UNSIGNED NOT NULL DEFAULT 30 AFTER exigir_checkin_dias');
            }
            if (!existingCols.has('boss_ativo')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN boss_ativo TINYINT(1) NOT NULL DEFAULT 1 AFTER periodo_ranking_dias');
            }
            if (!existingCols.has('boss_nome')) {
                await pool.query("ALTER TABLE configuracoes_arena ADD COLUMN boss_nome VARCHAR(80) NOT NULL DEFAULT 'Mestre Sombra — Desafio da Semana' AFTER boss_ativo");
            }
            if (!existingCols.has('boss_nivel')) {
                await pool.query('ALTER TABLE configuracoes_arena ADD COLUMN boss_nivel TINYINT UNSIGNED NOT NULL DEFAULT 15 AFTER boss_nome');
            }
            const [partidaCols] = await pool.query(`
                SELECT COLUMN_NAME
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'arena_partidas'
            `);
            const existingPartidaCols = new Set(partidaCols.map(c => c.COLUMN_NAME));
            if (!existingPartidaCols.has('pontos_desafiante')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN pontos_desafiante SMALLINT NULL DEFAULT NULL AFTER dano_causado');
            }
            if (!existingPartidaCols.has('pontos_oponente')) {
                await pool.query('ALTER TABLE arena_partidas ADD COLUMN pontos_oponente SMALLINT NULL DEFAULT NULL AFTER pontos_desafiante');
            }
            const [enumRows] = await pool.query(`
                SELECT COLUMN_TYPE
                FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = 'arena_partidas'
                  AND COLUMN_NAME = 'oponente_tipo'
                LIMIT 1
            `);
            const enumType = String(enumRows[0]?.COLUMN_TYPE || '').toLowerCase();
            if (enumType && (!enumType.includes('boss_semanal') || !enumType.includes('torre'))) {
                await pool.query("ALTER TABLE arena_partidas MODIFY COLUMN oponente_tipo ENUM('aluno', 'sparring_ia', 'boss_semanal', 'torre') NOT NULL DEFAULT 'aluno'");
            }
        } catch (migErr) {
            console.warn('[ArenaCombat] Aviso ao verificar colunas evolutivas:', migErr.message);
        }
        this.tablesEnsured = true;
    }

    async getConfig() {
        if (this.cache && (Date.now() - this.cacheAt) < CACHE_TTL_MS) {
            return { ...this.cache };
        }
        try {
            await this.ensureTables();
            const [rows] = await pool.query(
                `SELECT arena_ativo, limite_diario_lutas, limite_lutas_por_oponente_dia,
                        permitir_sparring_ia, exigir_avaliacao_rpg, permitir_desafiar_sem_avaliacao,
                        exigir_checkin_dias, periodo_ranking_dias,
                        boss_ativo, boss_nome, boss_nivel
                 FROM configuracoes_arena WHERE id = 1 LIMIT 1`
            );
            const normalized = rows.length > 0
                ? normalizeArenaConfig(rows[0], DEFAULT_ARENA_CONFIG)
                : { ...DEFAULT_ARENA_CONFIG };
            this.cache = normalized;
            this.cacheAt = Date.now();
            return { ...normalized };
        } catch (err) {
            console.warn('[ArenaCombat] Aviso ao ler configuração (usando padrão):', err.message);
            return { ...DEFAULT_ARENA_CONFIG };
        }
    }

    async saveConfig(payload = {}) {
        const current = await this.getConfig();
        const normalized = normalizeArenaConfig(payload, current);
        await this.ensureTables();
        await pool.query(
            `INSERT INTO configuracoes_arena (
                id, arena_ativo, limite_diario_lutas, limite_lutas_por_oponente_dia,
                permitir_sparring_ia, exigir_avaliacao_rpg, permitir_desafiar_sem_avaliacao,
                exigir_checkin_dias, periodo_ranking_dias,
                boss_ativo, boss_nome, boss_nivel
             )
             VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                arena_ativo = VALUES(arena_ativo),
                limite_diario_lutas = VALUES(limite_diario_lutas),
                limite_lutas_por_oponente_dia = VALUES(limite_lutas_por_oponente_dia),
                permitir_sparring_ia = VALUES(permitir_sparring_ia),
                exigir_avaliacao_rpg = VALUES(exigir_avaliacao_rpg),
                permitir_desafiar_sem_avaliacao = VALUES(permitir_desafiar_sem_avaliacao),
                exigir_checkin_dias = VALUES(exigir_checkin_dias),
                periodo_ranking_dias = VALUES(periodo_ranking_dias),
                boss_ativo = VALUES(boss_ativo),
                boss_nome = VALUES(boss_nome),
                boss_nivel = VALUES(boss_nivel)`,
            [
                normalized.arena_ativo ? 1 : 0,
                normalized.limite_diario_lutas,
                normalized.limite_lutas_por_oponente_dia,
                normalized.permitir_sparring_ia ? 1 : 0,
                normalized.exigir_avaliacao_rpg ? 1 : 0,
                normalized.permitir_desafiar_sem_avaliacao ? 1 : 0,
                normalized.exigir_checkin_dias,
                normalized.periodo_ranking_dias,
                normalized.boss_ativo ? 1 : 0,
                normalized.boss_nome,
                normalized.boss_nivel
            ]
        );
        this.cache = normalized;
        this.cacheAt = Date.now();
        return { ...normalized };
    }

    async getAdminStats() {
        try {
            await this.ensureTables();
            const { start, end } = getBahiaDayRange();
            const [rows] = await pool.query(
                `SELECT
                    COUNT(*) AS total_lutas,
                    SUM(CASE WHEN created_at BETWEEN ? AND ? THEN 1 ELSE 0 END) AS lutas_hoje
                 FROM arena_partidas`,
                [start, end]
            );
            return {
                total_lutas: Number(rows[0]?.total_lutas || 0),
                lutas_hoje: Number(rows[0]?.lutas_hoje || 0)
            };
        } catch (err) {
            console.warn('[ArenaCombat] Erro em getAdminStats:', err?.message);
            return { total_lutas: 0, lutas_hoje: 0 };
        }
    }

    async countTodayMatches(alunoId) {
        const aid = parseInt(alunoId, 10);
        if (!Number.isInteger(aid) || aid <= 0) return 0;
        try {
            await this.ensureTables();
            const { start, end } = getBahiaDayRange();
            const [rows] = await pool.query(
                `SELECT COUNT(*) AS total
                 FROM arena_partidas
                 WHERE desafiante_id = ?
                   AND created_at BETWEEN ? AND ?`,
                [aid, start, end]
            );
            return Number(rows[0]?.total || 0);
        } catch (err) {
            console.warn('[ArenaCombat] Erro em countTodayMatches:', err?.message);
            return 0;
        }
    }

    async countTodayMatchesAgainstOpponent(alunoId, oponenteId) {
        const aid = parseInt(alunoId, 10);
        const oid = parseInt(oponenteId, 10);
        if (!Number.isInteger(aid) || aid <= 0 || !Number.isInteger(oid) || oid <= 0) return 0;
        try {
            await this.ensureTables();
            const { start, end } = getBahiaDayRange();
            const [rows] = await pool.query(
                `SELECT COUNT(*) AS total
                 FROM arena_partidas
                 WHERE desafiante_id = ?
                   AND oponente_id = ?
                   AND oponente_tipo = 'aluno'
                   AND created_at BETWEEN ? AND ?`,
                [aid, oid, start, end]
            );
            return Number(rows[0]?.total || 0);
        } catch (err) {
            console.warn('[ArenaCombat] Erro em countTodayMatchesAgainstOpponent:', err?.message);
            return 0;
        }
    }

    async getTodayMatchesByOpponentMap(alunoId) {
        const aid = parseInt(alunoId, 10);
        const map = new Map();
        if (!Number.isInteger(aid) || aid <= 0) return map;
        try {
            await this.ensureTables();
            const { start, end } = getBahiaDayRange();
            const [rows] = await pool.query(
                `SELECT oponente_id, COUNT(*) AS total
                 FROM arena_partidas
                 WHERE desafiante_id = ?
                   AND oponente_tipo = 'aluno'
                   AND oponente_id IS NOT NULL
                   AND created_at BETWEEN ? AND ?
                 GROUP BY oponente_id`,
                [aid, start, end]
            );
            for (const r of rows) {
                map.set(Number(r.oponente_id), Number(r.total || 0));
            }
        } catch (err) {
            console.warn('[ArenaCombat] Erro em getTodayMatchesByOpponentMap:', err?.message);
        }
        return map;
    }

    _pruneExpiredMatches() {
        const now = Date.now();
        for (const [token, session] of this.pendingMatches.entries()) {
            if (!session || (now - session.createdAtMs) > MATCH_SESSION_TTL_MS) {
                this.pendingMatches.delete(token);
            }
        }
    }

    createMatchSession({ desafianteId, oponenteId = null, oponenteTipo = 'aluno', playerProfile, opponentProfile, revancheContext = null }) {
        this._pruneExpiredMatches();
        const matchToken = crypto.randomBytes(24).toString('hex');
        const allowedType = oponenteTipo === 'sparring_ia'
            ? 'sparring_ia'
            : (oponenteTipo === 'boss_semanal' ? 'boss_semanal' : 'aluno');
        const session = {
            match_token: matchToken,
            desafiante_id: Number(desafianteId),
            oponente_id: oponenteId ? Number(oponenteId) : null,
            oponente_tipo: allowedType,
            player_profile: playerProfile || null,
            opponent_profile: opponentProfile || null,
            revanche_context: revancheContext || null,
            createdAtMs: Date.now()
        };
        this.pendingMatches.set(matchToken, session);
        return session;
    }

    consumeMatchSession(token, desafianteId) {
        this._pruneExpiredMatches();
        const cleanToken = typeof token === 'string' ? token.trim() : '';
        if (!cleanToken) return null;
        const session = this.pendingMatches.get(cleanToken);
        if (!session) return null;
        if (Number(session.desafiante_id) !== Number(desafianteId)) {
            return null;
        }
        this.pendingMatches.delete(cleanToken);
        return session;
    }

    _pruneRecentResults() {
        const now = Date.now();
        for (const [token, entry] of this.recentResults.entries()) {
            if (!entry || (now - entry.savedAtMs) > 10 * 60 * 1000) {
                this.recentResults.delete(token);
            }
        }
    }

    async saveSessionPersistent(session) {
        if (!session || !session.match_token) return;
        try {
            await this.ensureTables();
            await pool.query(
                `INSERT INTO arena_match_sessions (match_token, desafiante_id, session_json, expires_at)
                 VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 20 MINUTE))
                 ON DUPLICATE KEY UPDATE
                    session_json = VALUES(session_json),
                    expires_at = VALUES(expires_at)`,
                [session.match_token, Number(session.desafiante_id || 0), JSON.stringify(session)]
            );
            pool.query(
                `DELETE FROM arena_match_sessions WHERE expires_at < DATE_SUB(NOW(), INTERVAL 1 HOUR)`
            ).catch(() => {});
        } catch (err) {
            console.warn('[ArenaCombat] Aviso ao persistir sessão de combate:', err?.message);
        }
    }

    async resolveOrConsumeSessionPersistent(token, desafianteId) {
        this._pruneRecentResults();
        const cleanToken = typeof token === 'string' ? token.trim() : '';
        const aid = Number(desafianteId || 0);
        if (!cleanToken) {
            return { alreadyCompleted: false, session: null };
        }

        const cached = this.recentResults.get(cleanToken);
        if (cached && Number(cached.desafiante_id) === aid && cached.data) {
            return { alreadyCompleted: true, cachedResult: cached.data };
        }

        const memSession = this.consumeMatchSession(cleanToken, aid);
        if (memSession) {
            pool.query(
                `UPDATE arena_match_sessions
                 SET consumed_at = NOW()
                 WHERE match_token = ? AND desafiante_id = ? AND consumed_at IS NULL`,
                [cleanToken, aid]
            ).catch(() => {});
            return { alreadyCompleted: false, session: memSession };
        }

        try {
            await this.ensureTables();
            const [rows] = await pool.query(
                `SELECT session_json, consumed_at, result_json, (expires_at > NOW()) AS not_expired
                 FROM arena_match_sessions
                 WHERE match_token = ? AND desafiante_id = ?
                 LIMIT 1`,
                [cleanToken, aid]
            );
            const row = rows[0];
            if (!row) {
                return { alreadyCompleted: false, session: null };
            }

            if (row.consumed_at !== null) {
                if (row.result_json) {
                    try {
                        const parsedResult = JSON.parse(row.result_json);
                        return { alreadyCompleted: true, cachedResult: parsedResult };
                    } catch {
                        return { alreadyCompleted: false, session: null };
                    }
                }
                return { alreadyCompleted: false, session: null };
            }

            if (!Number(row.not_expired)) {
                return { alreadyCompleted: false, session: null };
            }

            const [claimRes] = await pool.query(
                `UPDATE arena_match_sessions
                 SET consumed_at = NOW()
                 WHERE match_token = ? AND desafiante_id = ? AND consumed_at IS NULL`,
                [cleanToken, aid]
            );
            if (!claimRes || Number(claimRes.affectedRows || 0) <= 0) {
                const [retryRows] = await pool.query(
                    `SELECT result_json FROM arena_match_sessions WHERE match_token = ? AND desafiante_id = ? LIMIT 1`,
                    [cleanToken, aid]
                );
                if (retryRows[0]?.result_json) {
                    try {
                        return { alreadyCompleted: true, cachedResult: JSON.parse(retryRows[0].result_json) };
                    } catch {
                        return { alreadyCompleted: false, session: null };
                    }
                }
                return { alreadyCompleted: false, session: null };
            }

            try {
                const parsedSession = JSON.parse(row.session_json);
                return { alreadyCompleted: false, session: parsedSession };
            } catch {
                return { alreadyCompleted: false, session: null };
            }
        } catch (err) {
            console.warn('[ArenaCombat] Aviso ao recuperar sessão persistida:', err?.message);
            return { alreadyCompleted: false, session: null };
        }
    }

    async storeSessionResultPersistent(token, desafianteId, resultData) {
        const cleanToken = typeof token === 'string' ? token.trim() : '';
        const aid = Number(desafianteId || 0);
        if (!cleanToken || !resultData) return;

        this._pruneRecentResults();
        this.recentResults.set(cleanToken, {
            desafiante_id: aid,
            data: resultData,
            savedAtMs: Date.now()
        });

        try {
            await this.ensureTables();
            await pool.query(
                `UPDATE arena_match_sessions
                 SET consumed_at = COALESCE(consumed_at, NOW()), result_json = ?
                 WHERE match_token = ? AND desafiante_id = ?`,
                [JSON.stringify(resultData), cleanToken, aid]
            );
        } catch (err) {
            console.warn('[ArenaCombat] Aviso ao salvar cache idempotente da sessão:', err?.message);
        }
    }

    resetForTests() {
        this.invalidateCache();
        this.pendingMatches.clear();
        this.recentResults.clear();
    }
}

const arenaCombatService = new ArenaCombatService();

module.exports = {
    ARENA_URL,
    DEFAULT_ARENA_CONFIG,
    NOVICE_PILLARS,
    REVENGE_WIN_BONUS_POINTS,
    GRADUATION_SPECIAL_COMBOS,
    getRpgRankAttributeBonus,
    getGraduationAttributeBonus,
    resolveGraduationSpecialCombos,
    normalizeArenaConfig,
    evaluateChallengeEligibility,
    classifyRevengeMatch,
    resolveArchetypeSpecial,
    mapRpgToFighterStats,
    computeFighterPower,
    calculateMatchRankingPoints,
    deriveAiProfile,
    generateTrainingTip,
    resolveWikiRecommendation,
    resolveArenaGuideRecommendation,
    validateMatchResultPayload,
    getBahiaDateIso,
    getBahiaDayRange,
    ArenaCombatService,
    arenaCombatService
};
