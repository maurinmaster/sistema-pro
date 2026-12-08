const fs = require('fs');

/**
 * Regras Puras de Domínio (100% testáveis unitariamente sem dependência de banco ou HTTP)
 */

/**
 * Calcula a idade exata em anos a partir de uma data de nascimento
 */
function calculateAge(birthDateInput, referenceDate = new Date()) {
    if (!birthDateInput) return null;
    const birthDate = birthDateInput instanceof Date ? birthDateInput : new Date(birthDateInput);
    if (isNaN(birthDate.getTime())) return null;

    let age = referenceDate.getFullYear() - birthDate.getFullYear();
    const m = referenceDate.getMonth() - birthDate.getMonth();
    if (m < 0 || (m === 0 && referenceDate.getDate() < birthDate.getDate())) {
        age--;
    }
    return age;
}

/**
 * Valida se um aluno é menor de idade e se os dados do responsável legal foram informados
 */
function validateMinorGuardian(birthDateInput, responsavelNome, responsavelTelefone, referenceDate = new Date()) {
    const age = calculateAge(birthDateInput, referenceDate);
    if (age === null) {
        return { valid: false, isMinor: false, age: null, error: 'Data de nascimento inválida.' };
    }
    const isMinor = age < 18;
    if (isMinor && (!responsavelNome || !String(responsavelNome).trim() || !responsavelTelefone || !String(responsavelTelefone).trim())) {
        return {
            valid: false,
            isMinor: true,
            age,
            error: 'Para alunos menores de 18 anos, o nome e telefone do responsável são obrigatórios.'
        };
    }
    return { valid: true, isMinor, age, error: null };
}

/**
 * Avalia elegibilidade de check-in do aluno com base no status cadastral e faturas em atraso
 */
function evaluateCheckinEligibility(alunoStatus, faturasAtrasadasCount = 0) {
    if (alunoStatus === 'bloqueado') {
        return { status: 'bloqueado', motivoBloqueio: 'Aluno bloqueado na secretaria' };
    }
    if (alunoStatus === 'trancado') {
        return { status: 'bloqueado', motivoBloqueio: 'Matrícula trancada' };
    }
    if (alunoStatus === 'inativo') {
        return { status: 'bloqueado', motivoBloqueio: 'Aluno inativo' };
    }

    if (Number(faturasAtrasadasCount) > 0) {
        return { status: 'aprovado', motivoBloqueio: 'Possui fatura em atraso (Notificado)' };
    }

    return { status: 'aprovado', motivoBloqueio: null };
}

/**
 * Classifica transição contratual entre planos (Upgrade vs Downgrade) e define valor acordado final
 */
function classifyPlanTransition(valorPlanoAtual, valorPlanoNovo, novoValorAcordado) {
    const atual = Number(valorPlanoAtual) || 0;
    const novo = Number(valorPlanoNovo) || 0;
    const isUpgrade = novo > atual;
    const tipoTransicao = isUpgrade ? 'upgrade' : 'downgrade';

    const acordadoParsed = novoValorAcordado !== undefined && novoValorAcordado !== null
        ? Number(novoValorAcordado)
        : NaN;

    const valorFinal = !isNaN(acordadoParsed) && acordadoParsed > 0 ? acordadoParsed : novo;

    return {
        isUpgrade,
        tipoTransicao,
        valorFinal
    };
}

/**
 * Extrai ano, mês (0..11) e dia (1..31) no fuso horário America/Bahia (-03:00)
 */
function getBahiaDateParts(referenceDate = new Date()) {
    const ref = referenceDate instanceof Date && !isNaN(referenceDate.getTime())
        ? referenceDate
        : new Date();
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Bahia',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(ref);
        const year = Number(parts.find(p => p.type === 'year')?.value);
        const month = Number(parts.find(p => p.type === 'month')?.value) - 1;
        const day = Number(parts.find(p => p.type === 'day')?.value);
        if (Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day) && day >= 1 && day <= 31) {
            return { year, month, day };
        }
    } catch {
        // Fallback para ambiente sem suporte ao timezone IANA
    }
    return {
        year: ref.getFullYear(),
        month: ref.getMonth(),
        day: ref.getDate()
    };
}

/**
 * Retorna o dia atual do mês (1..31) no fuso horário America/Bahia
 */
function getCurrentDueDay(referenceDate = new Date()) {
    return getBahiaDateParts(referenceDate).day;
}

/**
 * Normaliza o dia de vencimento para o intervalo válido de calendário (1..31)
 */
function normalizeDueDay(diaVencimento, fallbackDay = getCurrentDueDay()) {
    const safeFallback = Math.min(Math.max(parseInt(String(fallbackDay), 10) || 1, 1), 31);
    if (diaVencimento === undefined || diaVencimento === null || String(diaVencimento).trim() === '') {
        return safeFallback;
    }
    const parsed = parseInt(String(diaVencimento).trim(), 10);
    if (!Number.isInteger(parsed)) {
        return safeFallback;
    }
    return Math.min(Math.max(parsed, 1), 31);
}

/**
 * Valida explicitamente o dia de vencimento recebido na API (1..31),
 * assumindo o dia atual quando omitido ou vazio.
 */
function parseDueDay(rawValue, referenceDate = new Date()) {
    if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
        return { valid: true, value: getCurrentDueDay(referenceDate) };
    }
    const trimmed = String(rawValue).trim();
    if (!/^\d{1,2}$/.test(trimmed)) {
        return { valid: false, error: 'O dia de vencimento deve ser um número inteiro entre 1 e 31.' };
    }
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num < 1 || num > 31) {
        return { valid: false, error: 'O dia de vencimento deve ser um número inteiro entre 1 e 31.' };
    }
    return { valid: true, value: num };
}

function lastDayOfMonth(year, monthIndexZeroBased) {
    return new Date(Date.UTC(year, monthIndexZeroBased + 1, 0)).getUTCDate();
}

function formatYMD(year, monthIndexZeroBased, day) {
    return `${year}-${String(monthIndexZeroBased + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Calcula a competência (YYYY-MM) e a data de vencimento (YYYY-MM-DD) para geração de fatura,
 * suportando dias 1..31 com ajuste automático para o último dia real em meses mais curtos.
 */
function computeNextDueDate(diaVencimento, referenceDate = new Date(), mode = 'next_month_if_past') {
    const { year: refYear, month: refMonth, day: refDay } = getBahiaDateParts(referenceDate);
    const dia = normalizeDueDay(diaVencimento, refDay);
    const competencia = `${refYear}-${String(refMonth + 1).padStart(2, '0')}`;
    const effectiveDayThisMonth = Math.min(dia, lastDayOfMonth(refYear, refMonth));

    if (effectiveDayThisMonth < refDay) {
        if (mode === 'plus_5_days_if_past') {
            const plus5 = new Date(Date.UTC(refYear, refMonth, refDay + 5));
            return {
                competencia,
                dataVencimento: formatYMD(plus5.getUTCFullYear(), plus5.getUTCMonth(), plus5.getUTCDate())
            };
        }
        if (mode === 'next_month_if_past') {
            const nextMonthRef = new Date(Date.UTC(refYear, refMonth + 1, 1));
            const nextYear = nextMonthRef.getUTCFullYear();
            const nextMonth = nextMonthRef.getUTCMonth();
            const nextDay = Math.min(dia, lastDayOfMonth(nextYear, nextMonth));
            return {
                competencia,
                dataVencimento: formatYMD(nextYear, nextMonth, nextDay)
            };
        }
    }

    return {
        competencia,
        dataVencimento: formatYMD(refYear, refMonth, effectiveDayThisMonth)
    };
}

/**
 * Decide se uma nova fatura deve ser gerada na competência atual e com qual valor,
 * ignorando faturas canceladas e considerando créditos de faturas já pagas na mesma competência.
 */
function calculateCompetenceInvoiceAmount(planValue, existingInvoices = []) {
    const targetValue = Number(planValue) || 0;
    if (targetValue <= 0) {
        return { shouldCreate: false, amount: 0, reason: 'zero_plan_value', observacoes: null };
    }

    const activeInvoices = (existingInvoices || []).filter(inv => inv && inv.status !== 'cancelado');

    const hasOpenInvoice = activeInvoices.some(inv => inv.status === 'pendente' || inv.status === 'atrasado');
    if (hasOpenInvoice) {
        return { shouldCreate: false, amount: 0, reason: 'existing_open_invoice', observacoes: null };
    }

    const totalPaid = activeInvoices
        .filter(inv => inv.status === 'pago' || inv.status === 'isento')
        .reduce((sum, inv) => sum + (Number(inv.valor_pago ?? inv.valor_original) || 0), 0);

    if (totalPaid <= 0) {
        return { shouldCreate: true, amount: Number(targetValue.toFixed(2)), reason: 'new_competence_invoice', observacoes: null };
    }

    const diff = Number((targetValue - totalPaid).toFixed(2));
    if (diff > 0) {
        return {
            shouldCreate: true,
            amount: diff,
            reason: 'upgrade_difference',
            observacoes: 'Diferença de plano sobre fatura já quitada na competência'
        };
    }

    return { shouldCreate: false, amount: 0, reason: 'already_paid_in_competence', observacoes: null };
}

/**
 * Valida a assinatura binária (magic bytes) de arquivos de imagem (JPEG, PNG, WEBP)
 */
function hasValidImageSignature(filePath) {
    try {
        const fd = fs.openSync(filePath, 'r');
        const buffer = Buffer.alloc(12);
        const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
        fs.closeSync(fd);

        if (bytesRead < 4) return false;

        // JPEG: FF D8 FF
        if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
            return true;
        }
        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (
            bytesRead >= 8 &&
            buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
            buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
        ) {
            return true;
        }
        // WEBP: RIFF....WEBP
        if (
            bytesRead >= 12 &&
            buffer.toString('ascii', 0, 4) === 'RIFF' &&
            buffer.toString('ascii', 8, 12) === 'WEBP'
        ) {
            return true;
        }
        // GIF: GIF87a ou GIF89a
        if (bytesRead >= 6) {
            const sig = buffer.toString('ascii', 0, 6).toUpperCase();
            if (sig === 'GIF87A' || sig === 'GIF89A') {
                return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}

/**
 * Formata nome completo em Title Case padronizado (preservando preposições PT-BR)
 * e gera versão compacta (Nome + Sobrenome) para evitar cortes com reticências.
 */
function formatShortDisplayName(fullName) {
    const raw = String(fullName || '').trim().replace(/\s+/g, ' ');
    if (!raw) return { shortName: 'Aluno', fullFormatted: 'Aluno' };

    const lowercaseWords = new Set(['da', 'de', 'do', 'das', 'dos', 'e']);
    const words = raw.split(' ').map((word, idx) => {
        const lower = word.toLowerCase();
        if (idx > 0 && lowercaseWords.has(lower)) {
            return lower;
        }
        return lower.charAt(0).toUpperCase() + lower.slice(1);
    });

    const fullFormatted = words.join(' ');
    if (words.length <= 2) {
        return { shortName: fullFormatted, fullFormatted };
    }

    const first = words[0];
    const second = words[1];
    const last = words[words.length - 1];

    if (!lowercaseWords.has(second.toLowerCase())) {
        const composedThree = `${first} ${second} ${last}`;
        if (composedThree.length <= 22) {
            return { shortName: composedThree, fullFormatted };
        }
    }

    return { shortName: `${first} ${last}`, fullFormatted };
}

/**
 * Formata telefone de forma flexível suportando padrão nacional (10-11 dígitos),
 * Brasil com DDI +55 (12-13 dígitos -> +55 (DD) XXXXX-XXXX) e internacional com '+' (até 15 dígitos).
 * Garante saída <= 20 caracteres (compatível com VARCHAR(20)).
 */
function formatPhoneFlexible(value) {
    const rawStr = String(value || '').trim();
    if (!rawStr) return '';
    const hasPlus = rawStr.startsWith('+');
    const digitsAll = rawStr.replace(/\D/g, '');
    if (!digitsAll) return hasPlus ? '+' : '';

    const isBrazilWithDdi = (
        (digitsAll.startsWith('55') && digitsAll.length >= 12) ||
        (hasPlus && digitsAll.startsWith('55'))
    );

    if (isBrazilWithDdi) {
        const br = digitsAll.slice(0, 13);
        const ddi = br.slice(0, 2);
        const rest = br.slice(2);
        if (rest.length === 0) return `+${ddi}`;
        if (rest.length <= 2) return `+${ddi} (${rest}`;
        if (rest.length <= 6) return `+${ddi} (${rest.slice(0, 2)}) ${rest.slice(2)}`;
        if (rest.length <= 10) return `+${ddi} (${rest.slice(0, 2)}) ${rest.slice(2, 6)}-${rest.slice(6)}`;
        return `+${ddi} (${rest.slice(0, 2)}) ${rest.slice(2, 7)}-${rest.slice(7, 11)}`;
    }

    if ((hasPlus && !digitsAll.startsWith('55')) || digitsAll.length > 11) {
        return `+${digitsAll.slice(0, 15)}`;
    }

    const digits = digitsAll.slice(0, 11);
    if (digits.length <= 2) return `(${digits}`;
    if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
    if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
}

/**
 * Valida telefone/WhatsApp aceitando:
 * - Nacional com DDD: 10 ou 11 dígitos
 * - Brasil com DDI 55: 12 ou 13 dígitos começando com 55
 * - Internacional com '+': 10 a 15 dígitos
 */
function validatePhoneInput(value) {
    const raw = String(value || '').trim();
    if (!raw) {
        return { valid: false, digits: '', formatted: '', error: 'Informe um telefone/WhatsApp válido com DDD.' };
    }
    const hasPlus = raw.startsWith('+');
    const digits = raw.replace(/\D/g, '');
    const isNational = digits.length >= 10 && digits.length <= 11;
    const isBrazilDdi = digits.startsWith('55') && digits.length >= 12 && digits.length <= 13;
    const isInternational = hasPlus && digits.length >= 10 && digits.length <= 15;

    if (!isNational && !isBrazilDdi && !isInternational) {
        return {
            valid: false,
            digits,
            formatted: '',
            error: 'Informe um telefone/WhatsApp válido com DDD (10–11 dígitos ou +55 com DDD e número).'
        };
    }

    return {
        valid: true,
        digits: isInternational ? digits.slice(0, 15) : (isBrazilDdi ? digits.slice(0, 13) : digits),
        formatted: formatPhoneFlexible(raw).slice(0, 20),
        error: null
    };
}

/**
 * Resolve cor e rótulo do indicador (point) na foto do aluno:
 * - Cinza (.status-dot-inativo): inativo ou trancado
 * - Vermelho (.status-dot-danger): inadimplente (faturas atrasadas) ou bloqueado
 * - Verde (.status-dot-ativo): ativo/experimental com plano cadastrado e em dia
 * - Amarelo (.status-dot-warning): ativo/experimental sem plano cadastrado
 */
function resolveAlunoAvatarStatus(aluno = {}) {
    const status = String(aluno.status || '').toLowerCase();
    const faturasAtrasadas = Number(aluno.faturas_atrasadas || 0);
    const hasPlano = Boolean(aluno.plano_nome || aluno.matricula_status === 'ativa');

    if (status === 'inativo' || status === 'trancado') {
        return {
            dotClass: 'status-dot-inativo',
            color: 'cinza',
            title: status === 'trancado' ? 'Trancado' : 'Inativo'
        };
    }

    if (faturasAtrasadas > 0 || status === 'bloqueado') {
        return {
            dotClass: 'status-dot-danger',
            color: 'vermelho',
            title: status === 'bloqueado' ? 'Bloqueado' : 'Inadimplente'
        };
    }

    if (hasPlano) {
        return {
            dotClass: 'status-dot-ativo',
            color: 'verde',
            title: status === 'experimental' ? 'Experimental com plano em dia' : 'Plano ativo e em dia'
        };
    }

    return {
        dotClass: 'status-dot-warning',
        color: 'amarelo',
        title: status === 'experimental' ? 'Experimental (sem plano)' : 'Sem plano cadastrado'
    };
}

const PAYMENT_METHODS = ['pix', 'cartao_credito', 'cartao_debito', 'dinheiro', 'boleto'];
const STUDENT_PAYMENT_METHODS = ['pix', 'cartao_credito'];

const PAYMENT_METHOD_LABELS = {
    pix: 'PIX',
    cartao_credito: 'Cartão de Crédito',
    cartao_debito: 'Cartão de Débito',
    dinheiro: 'Dinheiro (Presencial)',
    boleto: 'Boleto Bancário'
};

/**
 * Converte periodicidade em meses para ciclo de assinatura recorrente do Asaas.
 */
function mapPeriodicidadeToAsaasCycle(periodicidadeMeses) {
    const meses = parseInt(periodicidadeMeses, 10);
    if (meses === 3) return 'QUARTERLY';
    if (meses === 6) return 'SEMIANNUALLY';
    if (meses === 12) return 'YEARLY';
    return 'MONTHLY';
}

/**
 * Normaliza e valida forma de pagamento de planos e faturas.
 */
function normalizePaymentMethod(value, { defaultMethod = 'pix', allowNull = false, allowedMethods = PAYMENT_METHODS } = {}) {
    if (value === undefined || value === null || String(value).trim() === '') {
        if (allowNull) {
            return { valid: true, value: null, label: null, error: null };
        }
        return {
            valid: true,
            value: defaultMethod,
            label: PAYMENT_METHOD_LABELS[defaultMethod] || defaultMethod,
            error: null
        };
    }

    const raw = String(value).trim().toLowerCase();
    const aliasMap = {
        pix: 'pix',
        cartao_credito: 'cartao_credito',
        credit_card: 'cartao_credito',
        cartao: 'cartao_credito',
        cartao_debito: 'cartao_debito',
        debit_card: 'cartao_debito',
        debito: 'cartao_debito',
        dinheiro: 'dinheiro',
        cash: 'dinheiro',
        presencial: 'dinheiro',
        balcao: 'dinheiro',
        boleto: 'boleto'
    };

    const normalized = aliasMap[raw];
    const allowedSet = Array.isArray(allowedMethods) && allowedMethods.length > 0 ? allowedMethods : PAYMENT_METHODS;
    if (!normalized || !allowedSet.includes(normalized)) {
        const isStudentOnly = allowedSet.length === 2 && allowedSet.includes('pix') && allowedSet.includes('cartao_credito');
        return {
            valid: false,
            value: null,
            label: null,
            error: isStudentOnly
                ? 'Para o aluno, escolha apenas PIX ou Cartão de Crédito.'
                : 'Forma de pagamento inválida. Escolha PIX, Cartão de Crédito, Cartão de Débito, Boleto ou Dinheiro.'
        };
    }

    return {
        valid: true,
        value: normalized,
        label: PAYMENT_METHOD_LABELS[normalized] || normalized,
        error: null
    };
}

module.exports = {
    calculateAge,
    validateMinorGuardian,
    evaluateCheckinEligibility,
    classifyPlanTransition,
    getCurrentDueDay,
    normalizeDueDay,
    parseDueDay,
    computeNextDueDate,
    calculateCompetenceInvoiceAmount,
    hasValidImageSignature,
    formatShortDisplayName,
    formatPhoneFlexible,
    validatePhoneInput,
    resolveAlunoAvatarStatus,
    PAYMENT_METHODS,
    STUDENT_PAYMENT_METHODS,
    PAYMENT_METHOD_LABELS,
    normalizePaymentMethod,
    mapPeriodicidadeToAsaasCycle
};
