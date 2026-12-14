// Utilitários de Interface, Sanitização contra XSS e Notificações
const UI = {
    // Sanitização contra Cross-Site Scripting (XSS) em textos e atributos HTML
    escapeHtml(value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    },

    // Validação segura de URLs de imagem (bloqueia javascript:, data: malicioso, traversal, etc.)
    sanitizeUrl(url, fallback = '') {
        if (!url || typeof url !== 'string') return fallback;
        const trimmed = url.trim();
        if (!trimmed || trimmed.includes('..')) {
            return fallback;
        }
        if (
            trimmed.startsWith('https://') ||
            trimmed.startsWith('http://') ||
            trimmed.startsWith('/uploads/') ||
            trimmed.startsWith('/assets/')
        ) {
            return this.escapeHtml(trimmed);
        }
        return fallback;
    },

    // Validação segura de URL para atribuição direta em propriedades DOM (img.src / a.href sem escapar '&')
    getSafeImageUrl(url, fallback = '') {
        if (!url || typeof url !== 'string') return fallback;
        const trimmed = url.trim();
        if (!trimmed || trimmed.includes('..') || /[\s<>"'`\u0000-\u001F\u007F]/.test(trimmed)) {
            return fallback;
        }
        if (
            trimmed.startsWith('https://') ||
            trimmed.startsWith('http://') ||
            trimmed.startsWith('/uploads/') ||
            trimmed.startsWith('/assets/')
        ) {
            return trimmed;
        }
        return fallback;
    },

    // Validação de cores Hexadecimais para atributos style
    sanitizeColor(color, fallback = '#94a3b8') {
        if (!color || typeof color !== 'string') return fallback;
        const trimmed = color.trim();
        return /^#[0-9A-Fa-f]{3,8}$/.test(trimmed) ? trimmed : fallback;
    },

    // Sistema de Toasts
    showToast(message, type = 'info', duration = 3500) {
        const container = document.getElementById('toast-container');
        if (!container) return;

        const toast = document.createElement('div');
        toast.className = `toast toast-${this.escapeHtml(type)}`;
        
        let iconSvg = '';
        if (type === 'success') {
            iconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>`;
        } else if (type === 'error') {
            iconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
        } else if (type === 'warning') {
            iconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
        } else {
            iconSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
        }

        toast.innerHTML = `
            ${iconSvg}
            <div style="flex: 1;">${this.escapeHtml(message)}</div>
        `;

        container.appendChild(toast);

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(10px)';
            setTimeout(() => toast.remove(), 250);
        }, duration);
    },

    // Controle de Modais
    openModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) {
            modal.classList.add('active');
            document.body.style.overflow = 'hidden';
        }
    },

    closeModal(modalId) {
        const modal = document.getElementById(modalId);
        if (modal) {
            modal.classList.remove('active');
            if (!document.querySelector('.modal-overlay.active')) {
                document.body.style.overflow = '';
            }
        }
    },

    _photoLightboxBound: false,

    openPhotoLightbox(url, title = 'Foto do Aluno', options = {}) {
        const modal = document.getElementById('modal-foto-zoom');
        const imgEl = document.getElementById('foto-zoom-img');
        const tituloEl = document.getElementById('foto-zoom-titulo');
        const subEl = document.getElementById('foto-zoom-subtitulo');
        const openTabEl = document.getElementById('foto-zoom-open-tab');
        if (!modal || !imgEl) return;

        const safeFallback = this.getSafeImageUrl(options.fallbackUrl, '');
        const safeUrl = this.getSafeImageUrl(url, safeFallback);
        if (!safeUrl) {
            this.showToast('Nenhuma imagem válida disponível para ampliar.', 'warning');
            return;
        }

        if (!this._photoLightboxBound) {
            this._photoLightboxBound = true;
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    this.closePhotoLightbox();
                }
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && modal.classList.contains('active')) {
                    this.closePhotoLightbox();
                }
            });
        }

        imgEl.onerror = safeFallback && safeUrl !== safeFallback
            ? () => {
                imgEl.onerror = null;
                imgEl.src = safeFallback;
                if (openTabEl) openTabEl.style.display = 'none';
            }
            : null;
        imgEl.src = safeUrl;
        imgEl.alt = title || 'Foto do aluno';

        if (tituloEl) {
            tituloEl.textContent = title || 'Foto do Aluno';
        }
        if (subEl) {
            subEl.textContent = options.isFallback
                ? 'Avatar padrão (aluno sem foto de perfil cadastrada)'
                : 'Visualização ampliada da foto de perfil';
        }
        if (openTabEl) {
            if (!options.isFallback) {
                openTabEl.href = safeUrl;
                openTabEl.style.display = 'inline-flex';
            } else {
                openTabEl.removeAttribute('href');
                openTabEl.style.display = 'none';
            }
        }

        modal.classList.add('active');
        document.body.style.overflow = 'hidden';
    },

    closePhotoLightbox() {
        const modal = document.getElementById('modal-foto-zoom');
        const imgEl = document.getElementById('foto-zoom-img');
        if (imgEl) {
            imgEl.onerror = null;
        }
        if (modal) {
            modal.classList.remove('active');
        }
        if (!document.querySelector('.modal-overlay.active')) {
            document.body.style.overflow = '';
        }
    },

    // Formatação de Dinheiro em Real
    formatCurrency(value) {
        if (value === null || value === undefined) return 'R$ 0,00';
        return Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    },

    // Formatação de Datas
    formatDate(dateString) {
        if (!dateString) return '-';
        const d = new Date(dateString);
        return d.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
    },

    formatDateTime(dateString) {
        if (!dateString) return '-';
        const d = new Date(dateString);
        if (isNaN(d.getTime())) return '-';
        return d.toLocaleString('pt-BR', { timeZone: 'America/Bahia' });
    },

    // Dia atual do mês (1..31) no fuso America/Bahia
    getCurrentDayOfMonth(referenceDate = new Date()) {
        const ref = referenceDate instanceof Date && !isNaN(referenceDate.getTime())
            ? referenceDate
            : new Date();
        try {
            const parts = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'America/Bahia',
                day: '2-digit'
            }).formatToParts(ref);
            const day = Number(parts.find(p => p.type === 'day')?.value);
            if (Number.isInteger(day) && day >= 1 && day <= 31) {
                return day;
            }
        } catch {
            // Fallback local
        }
        return ref.getDate();
    },

    // Popula select de dia de vencimento com todos os dias do calendário (1..31) e pré-seleciona o dia indicado ou o dia atual
    populateDueDaySelect(selectEl, selectedDay = null) {
        if (!selectEl) return;
        const hoje = this.getCurrentDayOfMonth();
        const parsedSelected = selectedDay !== null && selectedDay !== undefined && String(selectedDay).trim() !== ''
            ? parseInt(String(selectedDay), 10)
            : NaN;
        const targetDay = Number.isInteger(parsedSelected) && parsedSelected >= 1 && parsedSelected <= 31
            ? parsedSelected
            : hoje;

        selectEl.innerHTML = '';
        for (let d = 1; d <= 31; d += 1) {
            const opt = document.createElement('option');
            opt.value = String(d);
            const labelNum = String(d).padStart(2, '0');
            opt.textContent = d === hoje ? `Dia ${labelNum} (Hoje)` : `Dia ${labelNum}`;
            if (d === targetDay) {
                opt.selected = true;
            }
            selectEl.appendChild(opt);
        }
        selectEl.value = String(targetDay);
    },

    // Cálculo exato de idade
    calculateAge(birthDateString) {
        if (!birthDateString) return null;
        const birthDate = new Date(birthDateString);
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const m = today.getMonth() - birthDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
            age--;
        }
        return age;
    },

    // Lei de Postel: Formatação tolerante de CPF (000.000.000-00)
    formatCPF(value) {
        const digits = String(value || '').replace(/\D/g, '').slice(0, 11);
        if (digits.length <= 3) return digits;
        if (digits.length <= 6) return `${digits.slice(0, 3)}.${digits.slice(3)}`;
        if (digits.length <= 9) return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
        return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
    },

    // Lei de Postel: Formatação tolerante de Telefone / WhatsApp (suporta nacional 10-11 dígitos, +55 DDI até 13 e internacional com '+' até 15)
    formatPhone(value) {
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
    },

    // Aplica máscaras automáticas nos campos de CPF e Telefone do DOM
    bindInputMasks() {
        if (typeof document === 'undefined') return;
        const cpfIds = ['aluno-cpf', 'aluno-resp-cpf'];
        const phoneIds = ['aluno-whatsapp', 'aluno-resp-fone', 'aluno-emergencia-fone'];

        cpfIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('input', (e) => {
                    e.target.value = this.formatCPF(e.target.value);
                });
            }
        });

        phoneIds.forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('input', (e) => {
                    e.target.value = this.formatPhone(e.target.value);
                });
            }
        });
    },

    resolveBeltColors(nome, corPrimaria, corSecundaria) {
        const pColor = this.sanitizeColor(corPrimaria, '#94a3b8');
        const rawSec = corSecundaria ? this.sanitizeColor(corSecundaria, '') : '';
        const text = String(nome || '');

        const colorMap = {
            branc: '#FFFFFF',
            amarel: '#EAB308',
            vermelh: '#EF4444',
            laranj: '#F97316',
            verde: '#22C55E',
            azul: '#3B82F6',
            marrom: '#78350F',
            pret: '#0F172A',
            rox: '#A855F7',
            cinz: '#64748B'
        };
        const inferHex = (word) => {
            const lower = String(word || '').toLowerCase();
            for (const [prefix, hex] of Object.entries(colorMap)) {
                if (lower.startsWith(prefix)) return hex;
            }
            return '';
        };

        const bicolorMatch = text.match(/\b(branc[oa]|amarel[oa]|vermelh[oa]|laranja|verde|azul|marrom|pret[oa]|rox[oa]|cinza)\s*(?:e|\/|\+)\s*(branc[oa]|amarel[oa]|vermelh[oa]|laranja|verde|azul|marrom|pret[oa]|rox[oa]|cinza)\b/i);
        let sColor = rawSec || '#1e293b';
        let isBicolor = false;

        if (bicolorMatch) {
            const inferredPrimary = inferHex(bicolorMatch[1]);
            const inferredSec = inferHex(bicolorMatch[2]);
            const resolvedPrimary = inferredPrimary || pColor;
            sColor = inferredSec || rawSec || sColor;
            isBicolor = Boolean(sColor && sColor.toLowerCase() !== resolvedPrimary.toLowerCase());
            return { isBicolor, pColor: resolvedPrimary, sColor };
        } else if (rawSec && ['#ffffff', '#f8fafc', '#f1f5f9'].includes(rawSec.toLowerCase()) && rawSec.toLowerCase() !== pColor.toLowerCase()) {
            sColor = rawSec;
            isBicolor = true;
        }

        return { isBicolor, pColor, sColor };
    },

    // Renderizador visual de insígnia / faixa
    renderBeltBadge(nome, corPrimaria, corSecundaria) {
        if (!nome) return '<span class="text-muted">Sem graduação</span>';
        const safeNome = this.escapeHtml(nome);
        const { isBicolor, pColor, sColor } = this.resolveBeltColors(nome, corPrimaria, corSecundaria);

        if (isBicolor) {
            return `
            <div class="belt-tag" title="${safeNome}">
                <div class="belt-pill belt-pill-bicolor" style="background: repeating-linear-gradient(135deg, ${pColor} 0px, ${pColor} 5px, ${sColor} 5px, ${sColor} 10px);"></div>
                <span>${safeNome}</span>
            </div>
        `;
        }

        return `
            <div class="belt-tag" title="${safeNome}">
                <div class="belt-pill" style="background: ${pColor};">
                    <div class="belt-pill-tip" style="background: ${sColor};"></div>
                </div>
                <span>${safeNome}</span>
            </div>
        `;
    },

    // Renderizador de status
    renderStatusBadge(status) {
        const raw = String(status || '').trim().toLowerCase();
        const statusMap = {
            ativo: { cls: 'ativo', label: 'Ativo' },
            ativa: { cls: 'ativo', label: 'Ativa' },
            inativo: { cls: 'inativo', label: 'Inativo' },
            inativa: { cls: 'inativo', label: 'Inativa' },
            trancado: { cls: 'trancado', label: 'Trancado' },
            trancada: { cls: 'trancado', label: 'Trancada' },
            cancelado: { cls: 'inativo', label: 'Cancelado' },
            cancelada: { cls: 'inativo', label: 'Cancelada' },
            encerrado: { cls: 'inativo', label: 'Encerrado' },
            encerrada: { cls: 'inativo', label: 'Encerrada' },
            bloqueado: { cls: 'bloqueado', label: 'Bloqueado' },
            experimental: { cls: 'experimental', label: 'Experimental' }
        };
        const entry = statusMap[raw] || {
            cls: 'inativo',
            label: status ? this.escapeHtml(String(status)) : 'Inativo'
        };
        return `<span class="badge-status ${entry.cls}">${entry.label}</span>`;
    },

    // Barramento leve de eventos (EventBus) para desacoplar comunicação entre módulos do frontend
    _listeners: {},
    on(event, handler) {
        if (!this._listeners[event]) this._listeners[event] = [];
        this._listeners[event].push(handler);
    },
    emit(event, detail = null) {
        if (this._listeners[event]) {
            this._listeners[event].forEach(fn => {
                try { fn(detail); } catch (e) { console.error(`Erro no evento ${event}:`, e); }
            });
        }
    }
};

if (typeof window !== 'undefined') {
    window.UI = UI;
    window.AppEvents = { on: UI.on.bind(UI), emit: UI.emit.bind(UI) };
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = UI;
}
