const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../db/connection');

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET || JWT_SECRET.length < 32) {
    console.error('❌ [SEGURANÇA CRÍTICA] A variável de ambiente JWT_SECRET não está definida ou possui menos de 32 caracteres.');
    process.exit(1);
}

const STAFF_ROLES = ['admin', 'professor', 'recepcao'];

// Armazenamento em memória para revogação imediata de JWTs (complementa sessoes_usuarios no banco)
const revokedTokenHashes = new Map();
const revokedUsersBefore = new Map();

const revocationCleanup = setInterval(() => {
    const now = Date.now();
    for (const [h, expMs] of revokedTokenHashes.entries()) {
        if (now > expMs) revokedTokenHashes.delete(h);
    }
    for (const [k, untilMs] of revokedUsersBefore.entries()) {
        if (now - untilMs > 48 * 60 * 60 * 1000) revokedUsersBefore.delete(k);
    }
}, 10 * 60 * 1000);
if (revocationCleanup.unref) revocationCleanup.unref();

function hashToken(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function revokeToken(token, expUnixSec = null) {
    if (!token || typeof token !== 'string') return;
    const expMs = expUnixSec && Number.isFinite(Number(expUnixSec))
        ? Number(expUnixSec) * 1000
        : Date.now() + 25 * 60 * 60 * 1000;
    revokedTokenHashes.set(hashToken(token), expMs);
}

function revokeUserSessions(userKey) {
    if (!userKey) return;
    revokedUsersBefore.set(String(userKey), Date.now());
}

function getUserRevocationKey(decoded) {
    if (!decoded) return null;
    if (decoded.cargo === 'aluno') {
        const aid = parseInt(decoded.aluno_id || decoded.id, 10);
        return (!Number.isNaN(aid) && aid > 0) ? `aluno:${aid}` : null;
    }
    const sid = parseInt(decoded.id, 10);
    return (!Number.isNaN(sid) && sid > 0) ? `staff:${sid}` : null;
}

function isTokenRevoked(token, decoded) {
    if (token && revokedTokenHashes.has(hashToken(token))) {
        return true;
    }
    const key = getUserRevocationKey(decoded);
    if (key && revokedUsersBefore.has(key)) {
        const revokedAtMs = revokedUsersBefore.get(key);
        const iatMs = decoded?.iat ? Number(decoded.iat) * 1000 : 0;
        if (!iatMs || iatMs <= revokedAtMs) {
            return true;
        }
    }
    return false;
}

/**
 * Middleware para validar Token JWT (inclui checagem de revogação e status ativo)
 */
async function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null;

    if (!token) {
        return res.status(401).json({
            success: false,
            error: 'Acesso não autorizado: token de autenticação ausente.'
        });
    }

    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
        return res.status(403).json({
            success: false,
            error: 'Token inválido ou expirado. Faça login novamente.'
        });
    }

    if (isTokenRevoked(token, decoded)) {
        return res.status(401).json({
            success: false,
            error: 'Sessão encerrada ou revogada. Faça login novamente.'
        });
    }

    if (process.env.NODE_ENV !== 'test') {
        try {
            if (decoded.cargo === 'aluno') {
                if (decoded.usuario_id) {
                    const [sessRows] = await pool.query(
                        'SELECT revogado FROM sessoes_usuarios WHERE usuario_id = ? AND token_hash = ? LIMIT 1',
                        [decoded.usuario_id, hashToken(token)]
                    );
                    if (sessRows.length > 0 && Number(sessRows[0].revogado) === 1) {
                        return res.status(401).json({
                            success: false,
                            error: 'Sessão encerrada. Faça login novamente.'
                        });
                    }
                }
                const alunoId = parseInt(decoded.aluno_id || decoded.id, 10);
                if (!Number.isInteger(alunoId) || alunoId <= 0) {
                    return res.status(401).json({ success: false, error: 'Sessão de aluno inválida.' });
                }
                const [alunoRows] = await pool.query(
                    'SELECT status FROM alunos WHERE id = ? AND deleted_at IS NULL LIMIT 1',
                    [alunoId]
                );
                if (alunoRows.length === 0 || alunoRows[0].status === 'bloqueado' || alunoRows[0].status === 'inativo') {
                    return res.status(401).json({
                        success: false,
                        error: 'Conta de aluno inativa ou bloqueada.'
                    });
                }
            } else {
                const [staffRows] = await pool.query(
                    'SELECT ativo, cargo FROM usuarios_equipe WHERE id = ? LIMIT 1',
                    [decoded.id]
                );
                if (staffRows.length === 0 || !staffRows[0].ativo) {
                    return res.status(401).json({
                        success: false,
                        error: 'Usuário da equipe inativo ou removido.'
                    });
                }
                decoded.cargo = staffRows[0].cargo;
            }
        } catch (dbErr) {
            console.error('[Auth] Erro ao validar estado da sessão no banco:', dbErr);
            return res.status(500).json({
                success: false,
                error: 'Erro interno ao validar autenticação.'
            });
        }
    }

    req.user = decoded;
    next();
}

/**
 * Middleware para controle de acesso baseado em cargos (RBAC)
 * @param  {...string} allowedRoles ('admin', 'recepcao', 'professor')
 */
function authorizeRoles(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({
                success: false,
                error: 'Usuário não autenticado.'
            });
        }

        if (!allowedRoles.includes(req.user.cargo)) {
            return res.status(403).json({
                success: false,
                error: `Acesso restrito: seu perfil (${req.user.cargo}) não tem permissão para realizar esta operação.`
            });
        }

        next();
    };
}

/**
 * Limitador de taxa (Rate Limiter) em memória por IP para proteção contra força bruta
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 10, message = 'Muitas requisições deste IP. Tente novamente mais tarde.' } = {}) {
    const hits = new Map();

    // Limpeza periódica para evitar vazamento de memória
    const interval = setInterval(() => {
        const now = Date.now();
        for (const [key, record] of hits.entries()) {
            if (now > record.resetTime) {
                hits.delete(key);
            }
        }
    }, Math.min(windowMs, 60 * 1000));

    if (interval.unref) interval.unref();

    return (req, res, next) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const now = Date.now();
        let record = hits.get(ip);

        if (!record || now > record.resetTime) {
            record = { count: 0, resetTime: now + windowMs };
            hits.set(ip, record);
        }

        record.count += 1;

        const remaining = Math.max(0, max - record.count);
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(record.resetTime / 1000)));

        if (record.count > max) {
            return res.status(429).json({
                success: false,
                error: message
            });
        }

        next();
    };
}

const requireStaff = authorizeRoles(...STAFF_ROLES);

module.exports = {
    authenticateToken,
    authorizeRoles,
    requireStaff,
    STAFF_ROLES,
    createRateLimiter,
    hashToken,
    revokeToken,
    revokeUserSessions,
    isTokenRevoked,
    JWT_SECRET
};
