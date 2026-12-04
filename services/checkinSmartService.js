/**
 * PRO COMBATE - Serviço de Domínio: Check-in Inteligente por Horário & Calendário de Presenças
 * Funções puras 100% testáveis sem dependência de banco ou HTTP.
 */

function toTitleWord(word = '') {
    const str = String(word || '').trim();
    if (!str) return '';
    return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

/**
 * Gera nomes curtos para exibição abaixo da foto no grid de check-in.
 * Usa o primeiro nome e diferencia homônimos com a inicial do último sobrenome (ex.: "Lucas S.").
 */
function getDisplayShortNames(alunos = []) {
    const counts = new Map();
    const parsedList = alunos.map((aluno) => {
        const raw = String(aluno?.nome_completo || aluno?.aluno_nome || '').trim();
        const parts = raw ? raw.split(/\s+/).filter(Boolean) : [];
        const firstRaw = parts[0] || 'Atleta';
        const firstKey = firstRaw.toLowerCase();
        counts.set(firstKey, (counts.get(firstKey) || 0) + 1);
        return {
            id: Number(aluno?.id || aluno?.aluno_id || 0),
            firstDisplay: toTitleWord(firstRaw),
            firstKey,
            lastInitial: parts.length > 1 ? parts[parts.length - 1].charAt(0).toUpperCase() : ''
        };
    });

    const result = new Map();
    for (const item of parsedList) {
        const isDup = (counts.get(item.firstKey) || 0) > 1;
        const shortName = (isDup && item.lastInitial)
            ? `${item.firstDisplay} ${item.lastInitial}.`
            : item.firstDisplay;
        result.set(item.id, shortName);
    }
    return result;
}

/**
 * Calcula a menor distância circular em minutos entre dois horários do dia (0..720).
 */
function circularMinutesDiff(minA, minB) {
    const a = ((Number(minA) || 0) % 1440 + 1440) % 1440;
    const b = ((Number(minB) || 0) % 1440 + 1440) % 1440;
    const diff = Math.abs(a - b);
    return Math.min(diff, 1440 - diff);
}

/**
 * Normaliza uma entrada de data/hora para formato YYYY-MM-DD (usado no calendário).
 */
function extractIsoDate(val) {
    if (!val) return '';
    if (val instanceof Date && !isNaN(val.getTime())) {
        return val.toISOString().slice(0, 10);
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : '';
}

/**
 * Retorna data e hora exatas no fuso GMT-3 (America/Bahia — Feira de Santana, BA),
 * independente do fuso horário do SO ou do servidor MySQL.
 */
function getBrazilNowParts(referenceDate = new Date()) {
    const baseMs = referenceDate instanceof Date && !isNaN(referenceDate.getTime())
        ? referenceDate.getTime()
        : Date.now();
    // Brasil/Bahia é fixo em UTC-03:00 (sem horário de verão)
    const brDate = new Date(baseMs - (3 * 60 * 60 * 1000));
    const ano = brDate.getUTCFullYear();
    const mes = brDate.getUTCMonth() + 1;
    const dia = brDate.getUTCDate();
    const hora = brDate.getUTCHours();
    const minuto = brDate.getUTCMinutes();
    const segundo = brDate.getUTCSeconds();

    const mm = String(mes).padStart(2, '0');
    const dd = String(dia).padStart(2, '0');
    const hh = String(hora).padStart(2, '0');
    const mi = String(minuto).padStart(2, '0');
    const ss = String(segundo).padStart(2, '0');

    return {
        ano,
        mes,
        dia,
        hora,
        minuto,
        segundo,
        dateIso: `${ano}-${mm}-${dd}`,
        timeHm: `${hh}:${mi}`,
        sqlDateTime: `${ano}-${mm}-${dd} ${hh}:${mi}:${ss}`,
        minutesOfDay: (hora * 60) + minuto
    };
}

/**
 * Valida e resolve data/hora de check-in (atual ou retroativo) no fuso GMT-3 (America/Bahia).
 * Rejeita formatos inválidos, datas inexistentes no calendário e datas futuras.
 */
function resolveRetroactiveCheckinDateTime(input = {}, referenceDate = new Date()) {
    const nowBr = getBrazilNowParts(referenceDate);
    const rawDate = input?.data_checkin;
    const rawTime = input?.hora_checkin;

    const hasExplicitDate = rawDate !== undefined && rawDate !== null && String(rawDate).trim() !== '';
    if (!hasExplicitDate) {
        return {
            valid: true,
            isRetroactive: false,
            dateIso: nowBr.dateIso,
            timeHm: nowBr.timeHm,
            sqlDateTime: nowBr.sqlDateTime
        };
    }

    const dateStr = String(rawDate).trim();
    const dateMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!dateMatch) {
        return { valid: false, error: 'Data de presença inválida. Use o formato YYYY-MM-DD.' };
    }

    const year = parseInt(dateMatch[1], 10);
    const month = parseInt(dateMatch[2], 10);
    const day = parseInt(dateMatch[3], 10);
    if (year < 2020) {
        return { valid: false, error: 'Data de presença fora do intervalo permitido.' };
    }

    const checkUtc = new Date(Date.UTC(year, month - 1, day));
    if (
        checkUtc.getUTCFullYear() !== year ||
        (checkUtc.getUTCMonth() + 1) !== month ||
        checkUtc.getUTCDate() !== day
    ) {
        return { valid: false, error: 'Data de presença inexistente no calendário.' };
    }

    if (dateStr > nowBr.dateIso) {
        return { valid: false, error: 'Não é possível registrar presença em uma data futura.' };
    }

    let timeHm = nowBr.timeHm;
    const hasExplicitTime = rawTime !== undefined && rawTime !== null && String(rawTime).trim() !== '';
    if (hasExplicitTime) {
        const timeStr = String(rawTime).trim();
        const timeMatch = timeStr.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
        if (!timeMatch) {
            return { valid: false, error: 'Horário inválido. Informe no formato HH:MM.' };
        }
        const hh = parseInt(timeMatch[1], 10);
        const mi = parseInt(timeMatch[2], 10);
        if (hh < 0 || hh > 23 || mi < 0 || mi > 59) {
            return { valid: false, error: 'Horário inválido. Informe um horário entre 00:00 e 23:59.' };
        }
        timeHm = `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
    }

    return {
        valid: true,
        isRetroactive: dateStr !== nowBr.dateIso,
        dateIso: dateStr,
        timeHm,
        sqlDateTime: `${dateStr} ${timeHm}:00`
    };
}

/**
 * Classifica e ordena alunos para o grid de check-in inteligente:
 * - Grupo 0 (Topo absoluto): alunos sem nenhum check-in anterior (1º Check-in)
 * - Grupo 1 (Horário atual / filtro): alunos que costumam treinar na faixa de horário (±windowMinutes)
 * - Grupo 2 (Demais horários): ordenados pela menor distância ao horário atual/alvo
 */
function rankStudentsForSmartCheckin(alunos = [], historyStatsMap = new Map(), options = {}) {
    const currentMinutes = Number.isFinite(Number(options.currentMinutes))
        ? Number(options.currentMinutes)
        : 12 * 60;
    const windowMinutes = Number.isFinite(Number(options.windowMinutes)) && Number(options.windowMinutes) > 0
        ? Number(options.windowMinutes)
        : 90;
    const selectedHour = (options.selectedHour !== null && options.selectedHour !== undefined && options.selectedHour !== '')
        ? Number(options.selectedHour)
        : null;
    const validSelectedHour = Number.isInteger(selectedHour) && selectedHour >= 0 && selectedHour <= 23
        ? selectedHour
        : null;

    const targetMinutes = validSelectedHour !== null
        ? (validSelectedHour * 60 + 30)
        : currentMinutes;

    const shortNames = getDisplayShortNames(alunos);

    const enriched = alunos.map((aluno) => {
        const id = Number(aluno.id || aluno.aluno_id);
        const stats = historyStatsMap instanceof Map
            ? historyStatsMap.get(id)
            : (historyStatsMap && historyStatsMap[id]);

        const totalCheckins = Number(stats?.total_checkins || 0);
        const minutosHistorico = Array.isArray(stats?.minutos_historico)
            ? stats.minutos_historico.map(Number).filter(n => Number.isFinite(n) && n >= 0 && n < 1440)
            : [];

        const isPrimeiroCheckin = totalCheckins === 0;

        // Calcula hora habitual ponderada por recência (minutosHistorico vem ordenado do mais recente ao mais antigo)
        const hourStats = new Map();
        minutosHistorico.forEach((m, idx) => {
            const h = Math.floor(m / 60);
            const weight = 1 / (1 + idx * 0.35);
            const cur = hourStats.get(h);
            if (!cur) {
                hourStats.set(h, { weightSum: weight, firstIdx: idx });
            } else {
                cur.weightSum += weight;
            }
        });

        let habitualHora = null;
        let bestWeight = -1;
        let bestFirstIdx = Infinity;
        for (const [h, info] of hourStats.entries()) {
            const isBetterWeight = info.weightSum > bestWeight + 1e-9;
            const isTieMoreRecent = Math.abs(info.weightSum - bestWeight) <= 1e-9 && info.firstIdx < bestFirstIdx;
            if (isBetterWeight || isTieMoreRecent) {
                bestWeight = info.weightSum;
                bestFirstIdx = info.firstIdx;
                habitualHora = h;
            }
        }

        // Quantos check-ins históricos caem dentro da janela de horário alvo
        let checkinsNaFaixa = 0;
        let minDistancia = 720;

        for (const m of minutosHistorico) {
            const d = circularMinutesDiff(m, targetMinutes);
            if (d < minDistancia) minDistancia = d;
            if (validSelectedHour !== null) {
                if (Math.floor(m / 60) === validSelectedHour || d <= 45) {
                    checkinsNaFaixa++;
                }
            } else if (d <= windowMinutes) {
                checkinsNaFaixa++;
            }
        }

        let prioridadeGrupo = 2;
        if (isPrimeiroCheckin) {
            prioridadeGrupo = 0;
        } else if (checkinsNaFaixa > 0) {
            prioridadeGrupo = 1;
        }

        const habitualLabel = isPrimeiroCheckin
            ? '1º Check-in'
            : (habitualHora !== null ? `${String(habitualHora).padStart(2, '0')}h` : 'Ativo');

        return {
            ...aluno,
            id,
            nome_curto: shortNames.get(id) || toTitleWord((aluno.nome_completo || '').split(/\s+/)[0] || 'Atleta'),
            total_checkins_historico: totalCheckins,
            is_primeiro_checkin: isPrimeiroCheckin,
            prioridade_grupo: prioridadeGrupo,
            horario_habitual_hora: habitualHora,
            horario_habitual_label: habitualLabel,
            ultimo_checkin_data: stats?.ultimo_checkin_data || null,
            ultimo_checkin_hora: stats?.ultimo_checkin_hora || null,
            checkins_na_faixa: checkinsNaFaixa,
            distancia_min: isPrimeiroCheckin ? 0 : minDistancia
        };
    });

    enriched.sort((a, b) => {
        if (a.prioridade_grupo !== b.prioridade_grupo) {
            return a.prioridade_grupo - b.prioridade_grupo;
        }
        if (a.prioridade_grupo === 1) {
            if (b.checkins_na_faixa !== a.checkins_na_faixa) {
                return b.checkins_na_faixa - a.checkins_na_faixa;
            }
            if (a.distancia_min !== b.distancia_min) {
                return a.distancia_min - b.distancia_min;
            }
        }
        if (a.prioridade_grupo === 2 && a.distancia_min !== b.distancia_min) {
            return a.distancia_min - b.distancia_min;
        }
        return String(a.nome_completo || '').localeCompare(String(b.nome_completo || ''), 'pt-BR');
    });

    return enriched;
}

/**
 * Agrupa os horários (horas cheias 0..23) mais usados nos check-ins históricos da academia.
 */
function extractDetectedHours(historyRows = []) {
    const map = new Map();
    for (const row of historyRows) {
        const hora = Number(row?.hora);
        if (!Number.isInteger(hora) || hora < 0 || hora > 23) continue;
        const qtd = Number(row?.qtd ?? 1);
        map.set(hora, (map.get(hora) || 0) + (Number.isFinite(qtd) && qtd > 0 ? qtd : 1));
    }

    return Array.from(map.entries())
        .map(([hora, total]) => ({
            hora,
            label: `${String(hora).padStart(2, '0')}h`,
            total
        }))
        .sort((a, b) => a.hora - b.hora);
}

/**
 * Constrói a matriz mensal do Calendário de Presenças do Aluno (presente, ausente, bloqueado, descanso, futuro, antes_cadastro).
 */
function buildAttendanceCalendarMonth(year, month1to12, checkinsList = [], options = {}) {
    const safeYear = Math.min(Math.max(parseInt(year, 10) || new Date().getFullYear(), 2020), 2100);
    const safeMonth = Math.min(Math.max(parseInt(month1to12, 10) || (new Date().getMonth() + 1), 1), 12);

    const todayIso = extractIsoDate(options.todayIso) || new Date().toISOString().slice(0, 10);
    const cadastroIso = extractIsoDate(options.dataCadastro);

    const byDate = new Map();
    for (const chk of checkinsList || []) {
        const dataIso = extractIsoDate(chk.data_local || chk.data_hora_checkin);
        if (!dataIso) continue;
        if (!byDate.has(dataIso)) byDate.set(dataIso, []);
        byDate.get(dataIso).push({
            id: Number(chk.id) || null,
            hora: chk.hora_local || (typeof chk.data_hora_checkin === 'string' && chk.data_hora_checkin.length >= 16
                ? chk.data_hora_checkin.slice(11, 16)
                : ''),
            modalidade_nome: chk.modalidade_nome || '',
            turma_nome: chk.turma_nome || 'Treino Livre',
            metodo: chk.metodo || '',
            status: chk.status || 'aprovado'
        });
    }

    const firstDateObj = new Date(Date.UTC(safeYear, safeMonth - 1, 1));
    const primeiroDiaSemana = firstDateObj.getUTCDay(); // 0=Dom .. 6=Sáb
    const totalDias = new Date(Date.UTC(safeYear, safeMonth, 0)).getUTCDate();

    const dias = [];
    const totais = {
        presentes: 0,
        ausentes: 0,
        bloqueados: 0,
        futuros: 0,
        descanso: 0,
        taxa_frequencia: 0
    };

    const mmStr = String(safeMonth).padStart(2, '0');

    for (let day = 1; day <= totalDias; day++) {
        const ddStr = String(day).padStart(2, '0');
        const dateIso = `${safeYear}-${mmStr}-${ddStr}`;
        const weekday = new Date(Date.UTC(safeYear, safeMonth - 1, day)).getUTCDay();
        const dayCheckins = byDate.get(dateIso) || [];
        const hasApproved = dayCheckins.some(c => c.status === 'aprovado');
        const hasBlocked = dayCheckins.length > 0 && !hasApproved;

        let estado = 'ausente';
        if (hasApproved) {
            estado = 'presente';
            totais.presentes++;
        } else if (hasBlocked) {
            estado = 'bloqueado';
            totais.bloqueados++;
        } else if (dateIso > todayIso) {
            estado = 'futuro';
            totais.futuros++;
        } else if (cadastroIso && dateIso < cadastroIso) {
            estado = 'antes_cadastro';
        } else if (weekday === 0) {
            estado = 'descanso';
            totais.descanso++;
        } else {
            estado = 'ausente';
            totais.ausentes++;
        }

        dias.push({
            dia: day,
            data: dateIso,
            dia_semana: weekday,
            hoje: dateIso === todayIso,
            estado,
            checkins: dayCheckins
        });
    }

    const baseTaxa = totais.presentes + totais.ausentes;
    totais.taxa_frequencia = baseTaxa > 0 ? Math.round((totais.presentes / baseTaxa) * 100) : 0;

    return {
        ano: safeYear,
        mes: safeMonth,
        primeiro_dia_semana: primeiroDiaSemana,
        total_dias: totalDias,
        dias,
        totais
    };
}

const ALLOWED_WEEKDAYS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'];

/**
 * Valida e normaliza payload de criação/edição de turmas (dias da semana, horários e capacidade).
 */
function validateTurmaPayload(body = {}) {
    const nome = String(body.nome || '').trim();
    if (nome.length < 2 || nome.length > 80) {
        return { valid: false, error: 'Informe um nome válido para a turma (entre 2 e 80 caracteres).' };
    }

    const modalidadeId = parseInt(body.modalidade_id, 10);
    if (Number.isNaN(modalidadeId) || modalidadeId <= 0) {
        return { valid: false, error: 'Selecione uma modalidade válida para a turma.' };
    }

    let professorId = null;
    if (body.professor_id !== undefined && body.professor_id !== null && String(body.professor_id).trim() !== '') {
        const parsedProf = parseInt(String(body.professor_id), 10);
        if (Number.isNaN(parsedProf) || parsedProf <= 0) {
            return { valid: false, error: 'Professor selecionado inválido.' };
        }
        professorId = parsedProf;
    }

    const rawDias = Array.isArray(body.dias_semana)
        ? body.dias_semana
        : String(body.dias_semana || '').split(',');
    const uniqueDiasSet = new Set(
        rawDias
            .map(d => String(d || '').trim().toUpperCase())
            .filter(d => ALLOWED_WEEKDAYS.includes(d))
    );
    const diasOrdenados = ALLOWED_WEEKDAYS.filter(d => uniqueDiasSet.has(d));
    if (diasOrdenados.length === 0) {
        return { valid: false, error: 'Selecione pelo menos um dia da semana para a turma.' };
    }

    const timeRegex = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
    const rawIni = String(body.horario_inicio || '').trim();
    const rawFim = String(body.horario_fim || '').trim();
    if (!timeRegex.test(rawIni) || !timeRegex.test(rawFim)) {
        return { valid: false, error: 'Informe horários válidos de início e término (formato HH:mm).' };
    }

    const normalizeTime = (t) => (t.length === 5 ? `${t}:00` : t);
    const horarioInicio = normalizeTime(rawIni);
    const horarioFim = normalizeTime(rawFim);
    if (horarioFim <= horarioInicio) {
        return { valid: false, error: 'O horário de término deve ser maior que o horário de início.' };
    }

    let capacidadeMaxima = null;
    if (body.capacidade_maxima !== undefined && body.capacidade_maxima !== null && String(body.capacidade_maxima).trim() !== '') {
        const cap = parseInt(String(body.capacidade_maxima), 10);
        if (Number.isNaN(cap) || cap < 1 || cap > 500) {
            return { valid: false, error: 'A capacidade máxima deve ser entre 1 e 500 alunos.' };
        }
        capacidadeMaxima = cap;
    }

    return {
        valid: true,
        data: {
            nome,
            modalidade_id: modalidadeId,
            professor_id: professorId,
            dias_semana: diasOrdenados.join(','),
            horario_inicio: horarioInicio,
            horario_fim: horarioFim,
            capacidade_maxima: capacidadeMaxima
        }
    };
}

/**
 * Sanitiza célula CSV para Excel PT-BR com proteção contra CSV/Formula Injection.
 */
function escapeCsvCell(val) {
    if (val === null || val === undefined) return '';
    let str = String(val).replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ');
    if (/^[=+\-@\t]/.test(str)) {
        str = `'${str}`;
    }
    if (/[;"]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function formatBrDateFromIso(isoStr) {
    const clean = extractIsoDate(isoStr);
    if (!clean) return '';
    const [y, m, d] = clean.split('-');
    return `${d}/${m}/${y}`;
}

/**
 * Gera conteúdo CSV UTF-8 com BOM e separador ';' pronto para Excel PT-BR.
 */
function buildCheckinsCsv(rows = [], tipo = 'detalhado') {
    const safeRows = Array.isArray(rows) ? rows : [];
    const lines = [];

    if (tipo === 'resumo_alunos') {
        lines.push(['Aluno', 'Status Cadastro', 'Modalidade', 'Total Presenças', 'Horário Habitual', 'Último Check-in', 'Dias sem Treinar'].map(escapeCsvCell).join(';'));
        for (const r of safeRows) {
            const ultimoFmt = r.ultimo_checkin_data
                ? `${formatBrDateFromIso(r.ultimo_checkin_data)}${r.ultimo_checkin_hora ? ` ${r.ultimo_checkin_hora}` : ''}`
                : 'Nunca registrou';
            const habit = (r.horario_habitual_hora !== null && r.horario_habitual_hora !== undefined)
                ? `${String(r.horario_habitual_hora).padStart(2, '0')}h`
                : '-';
            const diasSem = (r.dias_sem_treinar !== null && r.dias_sem_treinar !== undefined)
                ? String(r.dias_sem_treinar)
                : '-';
            lines.push([
                r.aluno_nome || r.nome_completo || '',
                r.status_cadastro || 'ativo',
                r.modalidade_nome || 'Geral',
                String(Number(r.total_presencas || 0)),
                habit,
                ultimoFmt,
                diasSem
            ].map(escapeCsvCell).join(';'));
        }
    } else {
        lines.push(['Data', 'Horário', 'Aluno', 'CPF', 'Modalidade', 'Turma', 'Status', 'Observação'].map(escapeCsvCell).join(';'));
        for (const r of safeRows) {
            lines.push([
                formatBrDateFromIso(r.data_local || r.data_hora_checkin),
                r.hora_checkin || '',
                r.aluno_nome || r.nome_completo || '',
                r.cpf || '',
                r.modalidade_nome || '',
                r.turma_nome || 'Treino Livre',
                r.status || 'aprovado',
                r.motivo_bloqueio || ''
            ].map(escapeCsvCell).join(';'));
        }
    }

    return `\uFEFF${lines.join('\r\n')}`;
}

function parseTimeToMinutes(timeStr) {
    if (!timeStr) return null;
    const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const hh = parseInt(match[1], 10);
    const mm = parseInt(match[2], 10);
    if (Number.isNaN(hh) || Number.isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
        return null;
    }
    return (hh * 60) + mm;
}

function getWeekdayCodeFromIso(dateIso) {
    if (!dateIso) return null;
    const clean = extractIsoDate(dateIso);
    if (!clean) return null;
    const [y, m, d] = clean.split('-').map(n => parseInt(n, 10));
    if (!y || !m || !d) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    const codes = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];
    return codes[dt.getUTCDay()] || null;
}

/**
 * Verifica se há alguma turma da grade acontecendo no dia/minuto informado
 * (com margem configurável antes do início e após o término, padrão ±30 min).
 */
function findActiveScheduledTurma(turmas = [], options = {}) {
    const safeTurmas = Array.isArray(turmas) ? turmas : [];
    const preMargin = Number.isFinite(Number(options.preMarginMinutes))
        ? Math.max(0, Number(options.preMarginMinutes))
        : 30;
    const postMargin = Number.isFinite(Number(options.postMarginMinutes))
        ? Math.max(0, Number(options.postMarginMinutes))
        : 30;
    const modFilter = (options.modalidadeId !== null && options.modalidadeId !== undefined && options.modalidadeId !== '')
        ? Number(options.modalidadeId)
        : null;

    const prepared = safeTurmas
        .map((t) => {
            const startMin = parseTimeToMinutes(t.horario_inicio || t.horario_inicio_hm);
            if (startMin === null) return null;
            const parsedEnd = parseTimeToMinutes(t.horario_fim || t.horario_fim_hm);
            const endMin = (parsedEnd !== null && parsedEnd > startMin) ? parsedEnd : (startMin + 60);
            const iniFmt = `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`;
            const fimFmt = `${String(Math.floor(endMin / 60) % 24).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
            const diasSet = new Set(
                String(t.dias_semana || '')
                    .split(',')
                    .map(d => d.trim().toUpperCase())
                    .filter(Boolean)
            );
            return {
                id: Number(t.id),
                modalidade_id: t.modalidade_id ? Number(t.modalidade_id) : null,
                nome: String(t.nome || '').trim(),
                dias_semana: Array.from(diasSet).join(','),
                diasSet,
                horario_inicio: iniFmt,
                horario_fim: fimFmt,
                startMin,
                endMin
            };
        })
        .filter(Boolean);

    if (prepared.length === 0) {
        return {
            hasScheduledTurmas: false,
            inSchedule: false,
            activeTurma: null,
            matchingTurmas: []
        };
    }

    const mins = Number(options.minutesOfDay);
    if (!Number.isFinite(mins) || mins < 0 || mins >= 1440) {
        return {
            hasScheduledTurmas: true,
            inSchedule: false,
            activeTurma: null,
            matchingTurmas: []
        };
    }

    const weekdayCode = options.dateIso ? getWeekdayCodeFromIso(options.dateIso) : null;
    const matchingTurmas = prepared.filter((t) => {
        const dayOk = t.diasSet.size === 0 || !weekdayCode || t.diasSet.has(weekdayCode);
        if (!dayOk) return false;
        return mins >= (t.startMin - preMargin) && mins <= (t.endMin + postMargin);
    });

    if (matchingTurmas.length === 0) {
        return {
            hasScheduledTurmas: true,
            inSchedule: false,
            activeTurma: null,
            matchingTurmas: []
        };
    }

    const sortedMatches = [...matchingTurmas].sort((a, b) => {
        if (modFilter) {
            const aMod = a.modalidade_id === modFilter ? 0 : 1;
            const bMod = b.modalidade_id === modFilter ? 0 : 1;
            if (aMod !== bMod) return aMod - bMod;
        }
        const aDiff = Math.abs(mins - a.startMin);
        const bDiff = Math.abs(mins - b.startMin);
        if (aDiff !== bDiff) return aDiff - bDiff;
        return a.startMin - b.startMin;
    });

    const formatOut = (t) => ({
        id: t.id,
        modalidade_id: t.modalidade_id,
        nome: t.nome,
        dias_semana: t.dias_semana,
        horario_inicio: t.horario_inicio,
        horario_fim: t.horario_fim
    });

    return {
        hasScheduledTurmas: true,
        inSchedule: true,
        activeTurma: formatOut(sortedMatches[0]),
        matchingTurmas: sortedMatches.map(formatOut)
    };
}

/**
 * Agrupa check-ins pelos horários pré-cadastrados em `turmas`.
 * - Registros explícitos com `registro_avulso` vão direto para a linha única de avulsos.
 * - Se o check-in tiver `turma_id` correspondente a uma turma ativa, vai direto para ela.
 * - Caso contrário, associa à turma cadastrada mais próxima do horário de check-in
 *   (priorizando mesma modalidade e dia da semana dentro da tolerância configurada).
 * - Quando há turmas cadastradas, todos os demais registros fora da grade são agrupados
 *   em uma única linha "Horários Avulsos / Particulares" ao final da lista.
 */
function aggregateCheckinsByScheduledTurmas(checkins = [], turmas = [], options = {}) {
    const safeCheckins = Array.isArray(checkins) ? checkins : [];
    const safeTurmas = Array.isArray(turmas) ? turmas : [];
    const maxWindowMinutes = Number.isFinite(Number(options.maxWindowMinutes))
        ? Math.max(15, Number(options.maxWindowMinutes))
        : 90;

    const preparedTurmas = safeTurmas
        .map((t) => {
            const startMin = parseTimeToMinutes(t.horario_inicio);
            if (startMin === null) return null;
            const parsedEnd = parseTimeToMinutes(t.horario_fim);
            const endMin = (parsedEnd !== null && parsedEnd > startMin) ? parsedEnd : (startMin + 60);
            const iniFmt = `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`;
            const fimFmt = `${String(Math.floor(endMin / 60) % 24).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
            const diasSet = new Set(
                String(t.dias_semana || '')
                    .split(',')
                    .map(d => d.trim().toUpperCase())
                    .filter(Boolean)
            );
            const turmaNome = String(t.nome || '').trim();
            const label = turmaNome ? `${iniFmt}–${fimFmt} • ${turmaNome}` : `${iniFmt}–${fimFmt}`;
            return {
                id: Number(t.id),
                modalidade_id: t.modalidade_id ? Number(t.modalidade_id) : null,
                nome: turmaNome,
                dias_semana: Array.from(diasSet).join(','),
                diasSet,
                horario_inicio: iniFmt,
                horario_fim: fimFmt,
                startMin,
                endMin,
                centerMin: startMin + 10,
                label
            };
        })
        .filter(Boolean);

    const turmaMap = new Map();
    const buckets = new Map();

    preparedTurmas.forEach((t) => {
        turmaMap.set(t.id, t);
        const key = `turma:${t.id}`;
        buckets.set(key, {
            key,
            turma_id: t.id,
            turma_nome: t.nome,
            horario_inicio: t.horario_inicio,
            horario_fim: t.horario_fim,
            dias_semana: t.dias_semana,
            label: t.label,
            is_turma_cadastrada: true,
            total_checkins: 0,
            alunosSet: new Set()
        });
    });

    const pickNearestTurma = (c) => {
        if (preparedTurmas.length === 0) return null;
        const checkinMin = parseTimeToMinutes(c.hora_local || c.hora_checkin);
        if (checkinMin === null) return null;

        let candidates = preparedTurmas;
        if (c.modalidade_id) {
            const modMatches = candidates.filter(t => t.modalidade_id === Number(c.modalidade_id));
            if (modMatches.length > 0) candidates = modMatches;
        }

        const weekdayCode = getWeekdayCodeFromIso(c.data_local || c.data_hora_checkin);
        if (weekdayCode) {
            const dayMatches = candidates.filter(t => t.diasSet.size === 0 || t.diasSet.has(weekdayCode));
            if (dayMatches.length > 0) candidates = dayMatches;
        }

        let best = null;
        let bestCenterDiff = Infinity;
        let bestOutsideDist = Infinity;

        for (const t of candidates) {
            let outsideDist = 0;
            if (checkinMin < t.startMin) {
                outsideDist = t.startMin - checkinMin;
            } else if (checkinMin > t.endMin) {
                outsideDist = checkinMin - t.endMin;
            }

            if (outsideDist > maxWindowMinutes) continue;

            const centerDiff = Math.abs(checkinMin - t.centerMin);
            if (
                centerDiff < bestCenterDiff ||
                (centerDiff === bestCenterDiff && outsideDist < bestOutsideDist) ||
                (centerDiff === bestCenterDiff && outsideDist === bestOutsideDist && (!best || t.startMin < best.startMin))
            ) {
                best = t;
                bestCenterDiff = centerDiff;
                bestOutsideDist = outsideDist;
            }
        }

        return best;
    };

    for (const c of safeCheckins) {
        if (!c || c.aluno_id === undefined || c.aluno_id === null) continue;
        const alunoId = Number(c.aluno_id);
        const isExplicitAvulso = c.registro_avulso === 1 || c.registro_avulso === true;
        let matched = null;

        if (!isExplicitAvulso) {
            if (c.turma_id && turmaMap.has(Number(c.turma_id))) {
                matched = turmaMap.get(Number(c.turma_id));
            } else {
                matched = pickNearestTurma(c);
            }
        }

        if (matched) {
            const b = buckets.get(`turma:${matched.id}`);
            b.total_checkins += 1;
            b.alunosSet.add(alunoId);
        } else if (preparedTurmas.length > 0) {
            const key = 'avulso:unico';
            if (!buckets.has(key)) {
                buckets.set(key, {
                    key,
                    turma_id: null,
                    turma_nome: null,
                    horario_inicio: null,
                    horario_fim: null,
                    dias_semana: null,
                    label: 'Horários Avulsos / Particulares',
                    is_turma_cadastrada: false,
                    is_avulso_agrupado: true,
                    total_checkins: 0,
                    alunosSet: new Set()
                });
            }
            const b = buckets.get(key);
            b.total_checkins += 1;
            b.alunosSet.add(alunoId);
        } else {
            const min = parseTimeToMinutes(c.hora_local || c.hora_checkin);
            const hh = min !== null ? String(Math.floor(min / 60)).padStart(2, '0') : '00';
            const key = `avulso:${hh}`;
            if (!buckets.has(key)) {
                buckets.set(key, {
                    key,
                    turma_id: null,
                    turma_nome: null,
                    horario_inicio: `${hh}:00`,
                    horario_fim: null,
                    dias_semana: null,
                    label: `Horário ${hh}:00`,
                    is_turma_cadastrada: false,
                    is_avulso_agrupado: false,
                    total_checkins: 0,
                    alunosSet: new Set()
                });
            }
            const b = buckets.get(key);
            b.total_checkins += 1;
            b.alunosSet.add(alunoId);
        }
    }

    return Array.from(buckets.values())
        .map(b => ({
            label: b.label,
            turma_id: b.turma_id,
            turma_nome: b.turma_nome,
            horario_inicio: b.horario_inicio,
            horario_fim: b.horario_fim,
            dias_semana: b.dias_semana,
            is_turma_cadastrada: b.is_turma_cadastrada,
            is_avulso_agrupado: Boolean(b.is_avulso_agrupado),
            total_checkins: b.total_checkins,
            alunos_unicos: b.alunosSet.size
        }))
        .sort((a, b) => {
            if (a.is_turma_cadastrada !== b.is_turma_cadastrada) return a.is_turma_cadastrada ? -1 : 1;
            if (b.total_checkins !== a.total_checkins) return b.total_checkins - a.total_checkins;
            const timeCmp = String(a.horario_inicio || '').localeCompare(String(b.horario_inicio || ''));
            if (timeCmp !== 0) return timeCmp;
            return String(a.label).localeCompare(String(b.label));
        });
}

module.exports = {
    ALLOWED_WEEKDAYS,
    getDisplayShortNames,
    circularMinutesDiff,
    extractIsoDate,
    getBrazilNowParts,
    resolveRetroactiveCheckinDateTime,
    rankStudentsForSmartCheckin,
    extractDetectedHours,
    buildAttendanceCalendarMonth,
    validateTurmaPayload,
    escapeCsvCell,
    buildCheckinsCsv,
    parseTimeToMinutes,
    getWeekdayCodeFromIso,
    findActiveScheduledTurma,
    aggregateCheckinsByScheduledTurmas
};
