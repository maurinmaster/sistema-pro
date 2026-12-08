const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const pool = require('../db/connection');
const { authenticateToken, authorizeRoles, revokeUserSessions } = require('../middlewares/auth');
const { validateMinorGuardian, hasValidImageSignature, parseDueDay, formatPhoneFlexible, normalizePaymentMethod } = require('../services/domainRules');
const { persistUploadedFile, removeUploadedFile, detectImageMimeFromFile } = require('../services/uploadStorage');
const MatriculaService = require('../services/matriculaService');
const emailService = require('../services/emailService');
const whatsappService = require('../services/whatsappService');
const notificationConfigService = require('../services/notificationConfigService');
const rpgEvaluationService = require('../services/rpgEvaluationService');
const examEligibilityService = require('../services/examEligibilityService');
const conquistasService = require('../services/conquistasService');
const checkinSmartService = require('../services/checkinSmartService');
const studentStatusService = require('../services/studentStatusService');

// Configuração do Multer para armazenamento de fotos de perfil
const uploadDir = path.join(__dirname, '../public/uploads/alunos');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const allowedExts = ['.jpg', '.jpeg', '.png', '.webp'];
        const ext = path.extname(file.originalname).toLowerCase();
        const safeExt = allowedExts.includes(ext) ? ext : '.jpg';
        const cleanName = `aluno-${Date.now()}-${Math.round(Math.random() * 1E6)}${safeExt}`;
        cb(null, cleanName);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB máx
    fileFilter: (req, file, cb) => {
        const allowedTypes = /^image\/(jpeg|jpg|png|webp)$/;
        const allowedExts = /\.(jpeg|jpg|png|webp)$/;
        const extname = allowedExts.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (extname && mimetype) {
            return cb(null, true);
        }
        cb(new Error('Apenas imagens nos formatos JPG, PNG ou WEBP são permitidas.'));
    }
});

// POST /api/alunos/upload-foto - Upload de foto de perfil (admin e recepcao)
router.post('/upload-foto', authenticateToken, authorizeRoles('admin', 'recepcao'), (req, res) => {
    upload.single('foto')(req, res, async (uploadErr) => {
        if (uploadErr) {
            return res.status(400).json({
                success: false,
                error: uploadErr.code === 'LIMIT_FILE_SIZE'
                    ? 'A imagem excede o limite máximo de 5MB.'
                    : (uploadErr.message || 'Erro no envio do arquivo.')
            });
        }

        try {
            if (!req.file) {
                return res.status(400).json({ success: false, error: 'Nenhum arquivo enviado.' });
            }

            // Verifica assinatura binária real do arquivo contra falsificação de extensão/MIME
            if (!hasValidImageSignature(req.file.path)) {
                try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
                return res.status(400).json({
                    success: false,
                    error: 'Arquivo inválido: o conteúdo binário não corresponde a uma imagem JPG, PNG ou WEBP legítima.'
                });
            }

            const fileUrl = `/uploads/alunos/${req.file.filename}`;
            await persistUploadedFile(fileUrl, req.file.path);
            res.json({
                success: true,
                message: 'Foto carregada com sucesso!',
                url: fileUrl
            });
        } catch (err) {
            console.error('Erro no upload de foto:', err);
            res.status(500).json({ success: false, error: 'Falha no processamento da imagem.' });
        }
    });
});

// Configuração do Multer para ícones personalizados de conquistas (admin e professor)
const conquistasUploadDir = path.join(__dirname, '../public/uploads/conquistas');
if (!fs.existsSync(conquistasUploadDir)) {
    fs.mkdirSync(conquistasUploadDir, { recursive: true });
}

const conquistaIconStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, conquistasUploadDir);
    },
    filename: (req, file, cb) => {
        const allowedExts = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
        const ext = path.extname(file.originalname || '').toLowerCase();
        const safeExt = allowedExts.includes(ext) ? ext : '.png';
        const cleanName = `icone-${Date.now()}-${Math.round(Math.random() * 1E6)}${safeExt}`;
        cb(null, cleanName);
    }
});

const uploadConquistaIcone = multer({
    storage: conquistaIconStorage,
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB máx
    fileFilter: (req, file, cb) => {
        const allowedTypes = /^image\/(jpeg|jpg|png|webp|gif)$/;
        const allowedExts = /\.(jpeg|jpg|png|webp|gif)$/;
        const extname = allowedExts.test(path.extname(file.originalname || '').toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype || '');
        if (extname && mimetype) {
            return cb(null, true);
        }
        cb(new Error('Apenas imagens PNG, JPG, WEBP ou GIF são permitidas para o ícone.'));
    }
});

// POST /api/alunos/conquistas-upload-icone - Upload de ícone personalizado de conquista (admin e professor)
router.post('/conquistas-upload-icone', authenticateToken, authorizeRoles('admin', 'professor'), (req, res) => {
    uploadConquistaIcone.single('icone')(req, res, async (uploadErr) => {
        if (uploadErr) {
            return res.status(400).json({
                success: false,
                error: uploadErr.code === 'LIMIT_FILE_SIZE'
                    ? 'O ícone excede o limite máximo de 2MB.'
                    : (uploadErr.message || 'Erro no envio do ícone.')
            });
        }

        try {
            if (!req.file) {
                return res.status(400).json({ success: false, error: 'Nenhum arquivo enviado.' });
            }

            const realMime = detectImageMimeFromFile(req.file.path);
            if (!realMime) {
                try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
                return res.status(400).json({
                    success: false,
                    error: 'Arquivo inválido: envie uma imagem PNG, JPG, WEBP ou GIF legítima.'
                });
            }

            const fileUrl = `/uploads/conquistas/${req.file.filename}`;
            await persistUploadedFile(fileUrl, req.file.path);
            res.json({
                success: true,
                url: fileUrl,
                message: 'Ícone enviado com sucesso!'
            });
        } catch (err) {
            console.error('Erro no upload de ícone de conquista:', err);
            res.status(500).json({ success: false, error: 'Falha no processamento do ícone.' });
        }
    });
});

// GET /api/alunos - Listagem com filtros, busca e estatísticas básicas (equipe)
router.get('/', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        await studentStatusService.syncAutoInactiveStudents(pool).catch(() => {});

        const { busca, status, modalidade_id, menor, ordem, limit, offset } = req.query;
        const hojeIso = checkinSmartService.getBrazilNowParts().dateIso;

        const orderByWhitelist = {
            recentes: 'a.created_at DESC, a.id DESC',
            antigos: 'a.created_at ASC, a.id ASC',
            nome_asc: 'a.nome_completo ASC',
            nome_desc: 'a.nome_completo DESC'
        };
        const orderByClause = orderByWhitelist[String(ordem || 'recentes').toLowerCase()] || orderByWhitelist.recentes;

        let query = `
            SELECT 
                a.id,
                a.nome_completo,
                a.cpf,
                a.data_nascimento,
                TIMESTAMPDIFF(YEAR, a.data_nascimento, ?) AS idade,
                a.genero,
                a.email,
                a.telefone_whatsapp,
                COALESCE(a.receber_whatsapp, 1) AS receber_whatsapp,
                a.responsavel_nome,
                a.responsavel_telefone,
                a.tipo_sanguineo,
                a.foto_perfil_url,
                a.status,
                a.created_at,
                -- Graduação atual principal
                MAX(gn.nome) AS graduacao_nome,
                MAX(gn.cor_hex_primaria) AS graduacao_cor_primaria,
                MAX(gn.cor_hex_secundaria) AS graduacao_cor_secundaria,
                MAX(m.nome) AS modalidade_nome,
                -- Plano e Matrícula ativa
                MAX(p.nome) AS plano_nome,
                MAX(mat.status) AS matricula_status,
                -- Total de presenças (subquery escalar evita produto cartesiano com faturas)
                (
                    SELECT COUNT(*) 
                    FROM checkins chk 
                    WHERE chk.aluno_id = a.id AND chk.status = 'aprovado'
                ) AS total_presencas,
                -- Status financeiro (atrasadas inclui pendentes vencidas; pendentes inclui a vencer)
                (
                    SELECT COUNT(*) 
                    FROM faturas f 
                    WHERE f.aluno_id = a.id 
                      AND (f.status = 'atrasado' OR (f.status = 'pendente' AND f.data_vencimento < ?))
                ) AS faturas_atrasadas,
                (
                    SELECT COUNT(*) 
                    FROM faturas f 
                    WHERE f.aluno_id = a.id 
                      AND f.status = 'pendente' AND f.data_vencimento >= ?
                ) AS faturas_pendentes,
                -- Última avaliação real feita (graduação avaliada ou avaliação técnica de desempenho)
                (
                    SELECT DATE_FORMAT(MAX(DATE(aag.data_avaliacao)), '%Y-%m-%d')
                    FROM aluno_avaliacoes_graduacao aag
                    WHERE aag.aluno_id = a.id
                      AND (
                          aag.total_pontos_obtidos > 0
                          OR (aag.observacoes_professor IS NOT NULL AND TRIM(aag.observacoes_professor) != '')
                      )
                ) AS ultima_avaliacao_graduacao,
                (
                    SELECT DATE_FORMAT(MAX(aad.data_avaliacao), '%Y-%m-%d')
                    FROM aluno_avaliacoes_desempenho aad
                    WHERE aad.aluno_id = a.id
                ) AS ultima_avaliacao_desempenho
            FROM alunos a
            LEFT JOIN aluno_graduacoes ag ON ag.id = (
                SELECT ag2.id
                FROM aluno_graduacoes ag2
                JOIN modalidades m2 ON m2.id = ag2.modalidade_id
                WHERE ag2.aluno_id = a.id AND ag2.atual = 1
                ${(modalidade_id && modalidade_id !== 'todas') ? 'AND ag2.modalidade_id = ?' : ''}
                ORDER BY (m2.nome LIKE '%Muay%') DESC, ag2.id DESC
                LIMIT 1
            )
            LEFT JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
            LEFT JOIN modalidades m ON m.id = ag.modalidade_id
            LEFT JOIN matriculas mat ON mat.aluno_id = a.id AND mat.status = 'ativa'
            LEFT JOIN planos p ON p.id = mat.plano_id
            WHERE a.deleted_at IS NULL
        `;

        const params = [hojeIso, hojeIso, hojeIso];
        if (modalidade_id && modalidade_id !== 'todas') {
            params.push(modalidade_id);
        }

        if (busca) {
            query += ` AND (a.nome_completo LIKE ? OR a.cpf LIKE ? OR a.email LIKE ? OR a.telefone_whatsapp LIKE ?)`;
            const b = `%${busca}%`;
            params.push(b, b, b, b);
        }

        if (status && status !== 'todos') {
            query += ` AND a.status = ?`;
            params.push(status);
        }

        if (modalidade_id && modalidade_id !== 'todas') {
            query += ` AND ag.modalidade_id = ?`;
            params.push(modalidade_id);
        }

        if (menor === 'sim') {
            query += ` AND TIMESTAMPDIFF(YEAR, a.data_nascimento, ?) < 18`;
            params.push(hojeIso);
        } else if (menor === 'nao') {
            query += ` AND TIMESTAMPDIFF(YEAR, a.data_nascimento, ?) >= 18`;
            params.push(hojeIso);
        }

        query += ` GROUP BY a.id ORDER BY ${orderByClause}`;

        if (limit !== undefined) {
            const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);
            const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);
            query += ` LIMIT ? OFFSET ?`;
            params.push(safeLimit, safeOffset);
        }

        const [rows] = await pool.query(query, params);

        const eligibilityByAluno = new Map();
        try {
            const alunoIds = rows.map(r => Number(r.id)).filter(id => Number.isInteger(id) && id > 0);
            if (alunoIds.length > 0) {
                const modFilter = (modalidade_id && modalidade_id !== 'todas') ? Number(modalidade_id) : null;
                const eligList = await examEligibilityService.loadExamEligibilityBatch(pool, {
                    alunoIds,
                    modalidadeId: Number.isInteger(modFilter) && modFilter > 0 ? modFilter : null,
                    includeInactive: true
                });
                for (const item of eligList) {
                    const prev = eligibilityByAluno.get(item.aluno_id);
                    if (!prev || (!prev.apto && item.apto)) {
                        eligibilityByAluno.set(item.aluno_id, item);
                    }
                }
            }
        } catch (eligErr) {
            console.warn('[Alunos] Aviso ao calcular aptidão em lote:', eligErr.message);
        }

        const enrichedRows = rows.map((row) => {
            const dtGrad = row.ultima_avaliacao_graduacao || null;
            const dtDesemp = row.ultima_avaliacao_desempenho || null;
            let ultimaAvaliacao = null;
            if (dtGrad && dtDesemp) {
                ultimaAvaliacao = dtGrad >= dtDesemp ? dtGrad : dtDesemp;
            } else {
                ultimaAvaliacao = dtGrad || dtDesemp || null;
            }
            const elig = eligibilityByAluno.get(Number(row.id)) || null;
            return {
                ...row,
                ultima_avaliacao_data: ultimaAvaliacao || (elig ? elig.ultima_avaliacao_data : null),
                aptidao_exame: elig ? {
                    apto: Boolean(elig.apto),
                    percentual: Number(elig.percentual_avaliacao || 0),
                    fonte: elig.aptidao_fonte,
                    motivo: elig.motivo_elegibilidade,
                    proxima_graduacao_nome: elig.graduacao_pretendida_nome
                } : null
            };
        });

        const [totals] = await pool.query(`
            SELECT
                SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) AS total_base,
                SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS total_lixeira
            FROM alunos
        `);

        res.json({
            success: true,
            count: enrichedRows.length,
            total_base: Number(totals[0]?.total_base || 0),
            total_lixeira: Number(totals[0]?.total_lixeira || 0),
            data: enrichedRows
        });
    } catch (err) {
        console.error('Erro ao listar alunos:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar alunos.' });
    }
});

// GET /api/alunos/lixeira - Lista de cadastros de alunos na lixeira (soft-deleted) (exclusivo admin)
router.get('/lixeira', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    try {
        const { busca } = req.query;
        let sql = `
            SELECT 
                a.id,
                a.nome_completo,
                a.cpf,
                a.email,
                a.telefone_whatsapp,
                a.foto_perfil_url,
                a.status,
                a.created_at,
                a.deleted_at,
                TIMESTAMPDIFF(DAY, a.deleted_at, NOW()) AS dias_na_lixeira
            FROM alunos a
            WHERE a.deleted_at IS NOT NULL
        `;
        const params = [];
        if (busca) {
            sql += ` AND (a.nome_completo LIKE ? OR a.cpf LIKE ? OR a.email LIKE ? OR a.telefone_whatsapp LIKE ?)`;
            const b = `%${busca}%`;
            params.push(b, b, b, b);
        }
        sql += ` ORDER BY a.deleted_at DESC`;

        const [rows] = await pool.query(sql, params);
        res.json({ success: true, count: rows.length, data: rows });
    } catch (err) {
        console.error('Erro ao listar lixeira de alunos:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar lixeira de alunos.' });
    }
});

// POST /api/alunos/lixeira/esvaziar - Apaga permanentemente todos os cadastros da lixeira (exclusivo admin)
router.post('/lixeira/esvaziar', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const [rows] = await conn.query('SELECT id FROM alunos WHERE deleted_at IS NOT NULL');
        let totalExcluidos = 0;

        for (const item of rows) {
            await executarExclusaoPermanente(conn, item.id);
            totalExcluidos++;
        }

        await conn.commit();
        res.json({
            success: true,
            message: `Lixeira esvaziada com sucesso. ${totalExcluidos} cadastro(s) excluído(s) permanentemente.`,
            count: totalExcluidos
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao esvaziar lixeira de alunos:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao esvaziar a lixeira de cadastros.' });
    } finally {
        conn.release();
    }
});

// GET /api/alunos/conquistas-modelos - Lista modelos personalizados de conquistas (Admin/Professor)
router.get('/conquistas-modelos', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const [rows] = await pool.query(`
            SELECT id, titulo, descricao, icone, categoria, cor_hex, criado_por, created_at
            FROM conquistas_modelos_custom
            ORDER BY id DESC
        `);
        res.json({
            success: true,
            data: rows.map(r => conquistasService.normalizeCustomTemplateRow(r))
        });
    } catch (err) {
        console.error('Erro ao listar modelos personalizados de conquistas:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao listar modelos de conquistas.' });
    }
});

// POST /api/alunos/conquistas-modelos - Cria um novo modelo personalizado reutilizável
router.post('/conquistas-modelos', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const validation = conquistasService.validateCustomTemplatePayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const d = validation.data;
        const criadoPor = req.user && req.user.id ? Number(req.user.id) : null;

        const [result] = await pool.query(`
            INSERT INTO conquistas_modelos_custom (titulo, descricao, icone, categoria, cor_hex, criado_por)
            VALUES (?, ?, ?, ?, ?, ?)
        `, [d.titulo, d.descricao, d.icone, d.categoria, d.cor_hex, criadoPor]);

        res.status(201).json({
            success: true,
            data: conquistasService.normalizeCustomTemplateRow({ id: result.insertId, ...d }),
            message: 'Modelo personalizado de conquista criado com sucesso!'
        });
    } catch (err) {
        console.error('Erro ao criar modelo personalizado de conquista:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao criar modelo de conquista.' });
    }
});

// PUT /api/alunos/conquistas-modelos/:modeloId - Edita modelo personalizado
router.put('/conquistas-modelos/:modeloId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const modeloId = parseInt(req.params.modeloId, 10);
        if (isNaN(modeloId) || modeloId <= 0) {
            return res.status(400).json({ success: false, error: 'ID do modelo inválido.' });
        }

        const validation = conquistasService.validateCustomTemplatePayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const d = validation.data;
        const [result] = await pool.query(`
            UPDATE conquistas_modelos_custom
            SET titulo = ?, descricao = ?, icone = ?, categoria = ?, cor_hex = ?
            WHERE id = ?
        `, [d.titulo, d.descricao, d.icone, d.categoria, d.cor_hex, modeloId]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Modelo de conquista não encontrado.' });
        }

        res.json({
            success: true,
            data: conquistasService.normalizeCustomTemplateRow({ id: modeloId, ...d }),
            message: 'Modelo personalizado atualizado com sucesso!'
        });
    } catch (err) {
        console.error('Erro ao atualizar modelo personalizado de conquista:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar modelo de conquista.' });
    }
});

// DELETE /api/alunos/conquistas-modelos/:modeloId - Exclui modelo personalizado
router.delete('/conquistas-modelos/:modeloId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const modeloId = parseInt(req.params.modeloId, 10);
        if (isNaN(modeloId) || modeloId <= 0) {
            return res.status(400).json({ success: false, error: 'ID do modelo inválido.' });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const [result] = await pool.query('DELETE FROM conquistas_modelos_custom WHERE id = ?', [modeloId]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Modelo de conquista não encontrado.' });
        }

        res.json({ success: true, message: 'Modelo personalizado excluído com sucesso.' });
    } catch (err) {
        console.error('Erro ao excluir modelo personalizado de conquista:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao excluir modelo de conquista.' });
    }
});

// GET /api/alunos/:id - Dossiê 360 do Aluno (equipe)
router.get('/:id', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const { id } = req.params;
        await MatriculaService.ensurePaymentSchema(pool);

        // 1. Dados cadastrais do aluno
        const [alunos] = await pool.query(`
            SELECT 
                a.*,
                TIMESTAMPDIFF(YEAR, a.data_nascimento, CURDATE()) AS idade
            FROM alunos a
            WHERE a.id = ? AND a.deleted_at IS NULL
        `, [id]);

        if (alunos.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const aluno = alunos[0];

        // 2. Matrícula e Plano (verificar antes para sincronizar primeira faixa se necessário)
        const [matriculas] = await pool.query(`
            SELECT 
                mat.*,
                p.nome AS plano_nome,
                p.valor_mensal,
                p.limite_checkins_semana
            FROM matriculas mat
            JOIN planos p ON p.id = mat.plano_id
            WHERE mat.aluno_id = ?
            ORDER BY (CASE WHEN mat.status = 'ativa' THEN 1 WHEN mat.status = 'trancada' THEN 2 ELSE 3 END), mat.id DESC
        `, [id]);

        if (matriculas.length > 0 && matriculas[0].status === 'ativa') {
            await MatriculaService.ensureStudentModalityGraduations(pool, id, matriculas[0].plano_id);
        }

        // 3. Histórico de Graduações e Avaliações Técnicas
        const [graduacoes] = await pool.query(`
            SELECT 
                ag.id,
                ag.modalidade_id,
                ag.graduacao_nivel_id,
                ag.data_graduacao,
                ag.observacoes,
                ag.atual,
                gn.nome AS nivel_nome,
                gn.cor_hex_primaria,
                gn.cor_hex_secundaria,
                gn.graus,
                gn.ordem_hierarquica,
                gn.requisitos_lista_json,
                gn.total_itens,
                gn.porcentagem_minima,
                gn.prajied_icone_url,
                gn.rpg_rank_minimo,
                gn.rpg_pontuacao_minima_atributo,
                gn.rpg_exige_apto_sparring,
                m.nome AS modalidade_nome,
                ue.nome AS professor_avaliador
            FROM aluno_graduacoes ag
            JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
            JOIN modalidades m ON m.id = ag.modalidade_id
            LEFT JOIN usuarios_equipe ue ON ue.id = ag.professor_avaliador_id
            WHERE ag.aluno_id = ?
            ORDER BY ag.atual DESC, ag.data_graduacao DESC, ag.id DESC
        `, [id]);

        // Carrega avaliações técnicas detalhadas e elegibilidade de retrocesso para as graduações ativas
        const activeGrads = graduacoes.filter(g => g.atual === 1);
        const avaliacoes = [];
        const rollbackByGradId = new Map();
        const modLevelsCache = new Map();

        for (const ag of activeGrads) {
            const modIdNum = Number(ag.modalidade_id);
            if (!modLevelsCache.has(modIdNum)) {
                const [lvlRows] = await pool.query(`
                    SELECT id, nome, ordem_hierarquica, cor_hex_primaria, cor_hex_secundaria
                    FROM graduacoes_niveis
                    WHERE modalidade_id = ?
                    ORDER BY ordem_hierarquica ASC, id ASC
                `, [ag.modalidade_id]);
                modLevelsCache.set(modIdNum, lvlRows);
            }

            const modHistory = graduacoes.filter(g => Number(g.modalidade_id) === modIdNum);
            const rollbackPlan = examEligibilityService.resolveGraduationRollbackPlan({
                historyForModality: modHistory,
                levelsForModality: modLevelsCache.get(modIdNum) || []
            });
            const rollbackMeta = rollbackPlan.allowed
                ? {
                    id: rollbackPlan.toLevel.id,
                    nome: rollbackPlan.toLevel.nome,
                    cor_hex_primaria: rollbackPlan.toLevel.cor_hex_primaria,
                    cor_hex_secundaria: rollbackPlan.toLevel.cor_hex_secundaria,
                    modo: rollbackPlan.mode
                }
                : null;
            rollbackByGradId.set(Number(ag.id), {
                pode_retroceder: Boolean(rollbackPlan.allowed),
                graduacao_anterior_retrocesso: rollbackMeta
            });

            const [evalRows] = await pool.query(`
                SELECT aag.*, ue.nome AS professor_nome
                FROM aluno_avaliacoes_graduacao aag
                LEFT JOIN usuarios_equipe ue ON ue.id = aag.professor_id
                WHERE aag.aluno_id = ? AND aag.modalidade_id = ? AND aag.graduacao_nivel_id = ?
            `, [id, ag.modalidade_id, ag.graduacao_nivel_id]);

            const [nextNivelRows] = await pool.query(`
                SELECT id, nome, cor_hex_primaria, cor_hex_secundaria, ordem_hierarquica, requisitos_lista_json, total_itens, porcentagem_minima, rpg_rank_minimo, rpg_pontuacao_minima_atributo, rpg_exige_apto_sparring
                FROM graduacoes_niveis
                WHERE modalidade_id = ? AND ordem_hierarquica > ?
                ORDER BY ordem_hierarquica ASC
                LIMIT 1
            `, [ag.modalidade_id, ag.ordem_hierarquica]);

            let reqList = [];
            try {
                if (ag.requisitos_lista_json) {
                    reqList = typeof ag.requisitos_lista_json === 'string'
                        ? JSON.parse(ag.requisitos_lista_json)
                        : ag.requisitos_lista_json;
                }
            } catch { }
            if (!Array.isArray(reqList) || reqList.length === 0) {
                reqList = ['Base e postura', 'Fundamentos técnicos', 'Aplicação prática', 'Defesa e bloqueio', 'Conduta marcial'];
            }

            let evalData = evalRows[0] || null;
            let itensAvaliados = [];
            if (evalData && evalData.itens_avaliados_json) {
                try {
                    itensAvaliados = typeof evalData.itens_avaliados_json === 'string'
                        ? JSON.parse(evalData.itens_avaliados_json)
                        : evalData.itens_avaliados_json;
                } catch { }
            }
            if (!Array.isArray(itensAvaliados) || itensAvaliados.length === 0) {
                itensAvaliados = reqList.map(item => ({ item: String(item).trim(), nota: 0 }));
            }

            const totalPossivel = itensAvaliados.length * 5;
            const totalObtido = evalData ? (evalData.total_pontos_obtidos || 0) : 0;
            const pct = totalPossivel > 0 ? (totalObtido / totalPossivel) * 100 : 0;
            const minPct = Number(ag.porcentagem_minima) || 70.00;
            const apto = evalData ? (evalData.apto === 1) : (pct >= minPct);

            avaliacoes.push({
                aluno_graduacao_id: ag.id,
                modalidade_id: ag.modalidade_id,
                modalidade_nome: ag.modalidade_nome,
                graduacao_nivel_id: ag.graduacao_nivel_id,
                nivel_nome: ag.nivel_nome,
                cor_hex_primaria: ag.cor_hex_primaria,
                cor_hex_secundaria: ag.cor_hex_secundaria,
                ordem_hierarquica: ag.ordem_hierarquica,
                porcentagem_minima: minPct,
                total_itens: ag.total_itens || reqList.length,
                requisitos_lista: reqList,
                itens_avaliados: itensAvaliados,
                total_pontos_obtidos: totalObtido,
                total_pontos_possiveis: totalPossivel,
                percentual_obtido: parseFloat(pct.toFixed(2)),
                apto: apto ? 1 : 0,
                observacoes_professor: evalData ? evalData.observacoes_professor : null,
                data_avaliacao: evalData ? evalData.data_avaliacao : null,
                professor_avaliador: evalData ? evalData.professor_nome : null,
                proxima_graduacao: nextNivelRows[0] || null,
                pode_retroceder: Boolean(rollbackPlan.allowed),
                graduacao_anterior_retrocesso: rollbackMeta
            });
        }

        const graduacoesEnriquecidas = graduacoes.map((g) => {
            const rb = rollbackByGradId.get(Number(g.id));
            return rb ? { ...g, ...rb } : g;
        });

        // 4. Histórico Financeiro / Faturas
        const { classifyFaturaPaymentOrigin } = require('../services/paymentReconciliationService');
        const [faturasRows] = await pool.query(`
            SELECT 
                f.id,
                f.competencia,
                f.valor_original,
                f.valor_desconto,
                f.valor_juros_multa,
                f.valor_pago,
                f.data_vencimento,
                f.data_pagamento,
                f.metodo_pagamento,
                f.status,
                f.asaas_payment_id,
                f.asaas_status,
                f.asaas_billing_type,
                f.asaas_invoice_url,
                f.observacoes
            FROM faturas f
            WHERE f.aluno_id = ?
            ORDER BY f.data_vencimento DESC
        `, [id]);

        const faturas = faturasRows.map((f) => {
            const origin = classifyFaturaPaymentOrigin(f);
            return {
                ...f,
                origem_pagamento: origin.origem,
                origem_label: origin.label
            };
        });

        // 5. Histórico de Check-ins / Presenças (últimos 365 registros para calendário 360°)
        const [checkins] = await pool.query(`
            SELECT 
                c.id,
                c.data_hora_checkin,
                DATE_FORMAT(c.data_hora_checkin, '%Y-%m-%d') AS data_local,
                DATE_FORMAT(c.data_hora_checkin, '%H:%i') AS hora_local,
                c.metodo,
                c.status,
                m.nome AS modalidade_nome,
                t.nome AS turma_nome
            FROM checkins c
            JOIN modalidades m ON m.id = c.modalidade_id
            LEFT JOIN turmas t ON t.id = c.turma_id
            WHERE c.aluno_id = ?
            ORDER BY c.data_hora_checkin DESC
            LIMIT 365
        `, [id]);

        // 6. Avaliações Técnicas Gamificadas (RPG) & Histórico
        const [avaliacoesDesempenhoRows] = await pool.query(`
            SELECT aad.*, ue.nome AS professor_nome
            FROM aluno_avaliacoes_desempenho aad
            LEFT JOIN usuarios_equipe ue ON ue.id = aad.professor_id
            WHERE aad.aluno_id = ?
            ORDER BY aad.data_avaliacao DESC, aad.id DESC
        `, [id]);

        const avaliacoesDesempenho = avaliacoesDesempenhoRows.map(r => rpgEvaluationService.normalizeRpgRow(r));
        const rpgOnly = avaliacoesDesempenho.filter(r => r.is_rpg);
        const rpgAtual = rpgOnly[0] || null;
        const rpgAnterior = rpgOnly[1] || null;
        const targetAval = avaliacoes.find(a => (a.modalidade_nome || '').toLowerCase().includes('muay') && a.proxima_graduacao)
            || avaliacoes.find(a => a.proxima_graduacao)
            || null;
        const requisitosExame = rpgEvaluationService.evaluateExamProgressionLock(
            rpgAtual,
            targetAval ? targetAval.proxima_graduacao : null
        );

        // 7. Conquistas de Luta / Honrarias concedidas pelo Professor + Modelos Customizados
        let conquistasProfessor = [];
        let conquistasModelosCustom = [];
        try {
            await conquistasService.ensureProfessorAchievementsSchema(pool);
            const [[conqProfRows], [modelosRows]] = await Promise.all([
                pool.query(`
                    SELECT acm.*, ue.nome AS professor_nome
                    FROM aluno_conquistas_manuais acm
                    LEFT JOIN usuarios_equipe ue ON ue.id = acm.professor_id
                    WHERE acm.aluno_id = ?
                    ORDER BY acm.data_conquista DESC, acm.id DESC
                `, [id]),
                pool.query(`
                    SELECT id, titulo, descricao, icone, categoria, cor_hex, criado_por, created_at
                    FROM conquistas_modelos_custom
                    ORDER BY id DESC
                `)
            ]);
            conquistasProfessor = conqProfRows.map(r => conquistasService.normalizeProfessorAchievementRow(r));
            conquistasModelosCustom = modelosRows.map(r => conquistasService.normalizeCustomTemplateRow(r));
        } catch (conqErr) {
            console.warn('Aviso ao consultar conquistas do professor no dossiê:', conqErr.message);
        }

        res.json({
            success: true,
            data: {
                aluno,
                graduacoes: graduacoesEnriquecidas,
                avaliacoes,
                avaliacoes_desempenho: avaliacoesDesempenho,
                avaliacao_rpg: {
                    atual: rpgAtual,
                    anterior: rpgAnterior,
                    deltas: rpgEvaluationService.computeRpgDeltas(rpgAtual, rpgAnterior),
                    historico: rpgOnly,
                    requisitos_exame: requisitosExame
                },
                conquistas_professor: conquistasProfessor,
                conquistas_presets: conquistasService.PROFESSOR_ACHIEVEMENT_PRESETS,
                conquistas_modelos_custom: conquistasModelosCustom,
                matricula: matriculas[0] || null,
                matriculas_historico: matriculas,
                faturas,
                checkins
            }
        });
    } catch (err) {
        console.error('Erro ao buscar dossiê do aluno:', err);
        res.status(500).json({ success: false, error: 'Erro ao buscar detalhes do aluno.' });
    }
});

// POST /api/alunos - Criar novo aluno (admin e recepcao)
router.post('/', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    let conn = null;
    try {
        const {
            nome_completo,
            cpf,
            data_nascimento,
            genero,
            email,
            senha,
            telefone_whatsapp,
            responsavel_nome,
            responsavel_cpf,
            responsavel_telefone,
            contato_emergencia_nome,
            contato_emergencia_fone,
            tipo_sanguineo,
            observacoes_medicas,
            foto_perfil_url,
            status = 'ativo',
            receber_whatsapp,
            // Opcionais na criação inicial
            modalidade_id,
            graduacao_nivel_id,
            plano_id,
            dia_vencimento,
            forma_pagamento,
            debito_recorrente
        } = req.body;

        const parsedDueDay = parseDueDay(dia_vencimento);
        if (plano_id && !parsedDueDay.valid) {
            return res.status(400).json({
                success: false,
                error: parsedDueDay.error
            });
        }

        const payCheck = normalizePaymentMethod(forma_pagamento, { defaultMethod: 'pix' });
        if (plano_id && !payCheck.valid) {
            return res.status(400).json({
                success: false,
                error: payCheck.error
            });
        }

        if (!nome_completo || !data_nascimento || !telefone_whatsapp) {
            return res.status(400).json({
                success: false,
                error: 'Nome completo, data de nascimento e WhatsApp são campos obrigatórios.'
            });
        }

        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({
                success: false,
                error: 'O e-mail do aluno é obrigatório e deve ser válido.'
            });
        }

        const rawSenha = typeof senha === 'string' ? senha.trim() : '';
        if (rawSenha.length < 6 || rawSenha.length > 128) {
            return res.status(400).json({
                success: false,
                error: 'A senha de acesso é obrigatória e deve ter entre 6 e 128 caracteres.'
            });
        }

        // Validação de Menor de Idade via regra de domínio centralizada
        const minorCheck = validateMinorGuardian(data_nascimento, responsavel_nome, responsavel_telefone);
        if (!minorCheck.valid) {
            return res.status(400).json({
                success: false,
                error: minorCheck.error
            });
        }

        conn = await pool.getConnection();
        await conn.beginTransaction();

        // Verifica duplicidade de e-mail em alunos ativos ou usuários de alunos
        const [dupEmail] = await conn.query(
            'SELECT id FROM alunos WHERE email = ? AND deleted_at IS NULL LIMIT 1',
            [normalizedEmail]
        );
        const [dupUsuario] = await conn.query(
            'SELECT id FROM usuarios_alunos WHERE email = ? LIMIT 1',
            [normalizedEmail]
        );
        if (dupEmail.length > 0 || dupUsuario.length > 0) {
            await conn.rollback();
            return res.status(409).json({
                success: false,
                error: 'Este e-mail já está cadastrado para outro aluno.'
            });
        }

        const passwordHash = await bcrypt.hash(rawSenha, 10);
        const receberWhatsappFlag = (receber_whatsapp === false || receber_whatsapp === 0 || receber_whatsapp === '0') ? 0 : 1;
        await whatsappService.ensureWhatsAppColumn();

        // Insere aluno
        const [result] = await conn.query(`
            INSERT INTO alunos (
                nome_completo, cpf, data_nascimento, genero, email, senha_app_hash, telefone_whatsapp, receber_whatsapp,
                responsavel_nome, responsavel_cpf, responsavel_telefone,
                contato_emergencia_nome, contato_emergencia_fone, tipo_sanguineo, observacoes_medicas,
                foto_perfil_url, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            nome_completo.trim(),
            cpf ? cpf.trim() : null,
            data_nascimento,
            genero || 'Outro',
            normalizedEmail,
            passwordHash,
            (formatPhoneFlexible(telefone_whatsapp) || String(telefone_whatsapp).trim()).slice(0, 20),
            receberWhatsappFlag,
            responsavel_nome ? responsavel_nome.trim() : null,
            responsavel_cpf ? responsavel_cpf.trim() : null,
            responsavel_telefone ? (formatPhoneFlexible(responsavel_telefone) || String(responsavel_telefone).trim()).slice(0, 20) : null,
            contato_emergencia_nome ? contato_emergencia_nome.trim() : null,
            contato_emergencia_fone ? (formatPhoneFlexible(contato_emergencia_fone) || String(contato_emergencia_fone).trim()).slice(0, 20) : null,
            tipo_sanguineo || null,
            observacoes_medicas ? observacoes_medicas.trim() : null,
            foto_perfil_url || `https://ui-avatars.com/api/?name=${encodeURIComponent(nome_completo)}&background=0284c7&color=fff&size=200`,
            status
        ]);

        const alunoId = result.insertId;

        // Cria credencial de acesso no Portal do Aluno para login imediato
        await conn.query(`
            INSERT INTO usuarios_alunos (aluno_id, email, senha_hash, status, email_verificado)
            VALUES (?, ?, ?, 'ativo', 1)
        `, [alunoId, normalizedEmail, passwordHash]);

        // Garante que todo atleta cadastrado já inicie com a primeira graduação
        let finalModalidadeId = modalidade_id ? parseInt(modalidade_id, 10) : null;
        let finalGraduacaoNivelId = graduacao_nivel_id ? parseInt(graduacao_nivel_id, 10) : null;

        if (!finalModalidadeId || !finalGraduacaoNivelId) {
            if (!finalModalidadeId) {
                const [mods] = await conn.query(`
                    SELECT id FROM modalidades
                    WHERE ativo = 1
                    ORDER BY (nome LIKE '%Muay%') DESC, id ASC
                    LIMIT 1
                `);
                if (mods.length > 0) finalModalidadeId = mods[0].id;
            }

            if (finalModalidadeId && !finalGraduacaoNivelId) {
                const [niveis] = await conn.query(`
                    SELECT id FROM graduacoes_niveis
                    WHERE modalidade_id = ?
                    ORDER BY ordem_hierarquica ASC, id ASC
                    LIMIT 1
                `, [finalModalidadeId]);
                if (niveis.length > 0) finalGraduacaoNivelId = niveis[0].id;
            }
        }

        if (finalModalidadeId && finalGraduacaoNivelId) {
            await conn.query(`
                INSERT INTO aluno_graduacoes (
                    aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, observacoes, atual
                ) VALUES (?, ?, ?, CURDATE(), 'Graduação inicial automática.', 1)
            `, [alunoId, finalModalidadeId, finalGraduacaoNivelId]);
        }

        // Se informou plano para matrícula imediata (usa MatriculaService centralizado)
        let enrollmentResult = null;
        if (plano_id) {
            const debitoRec = (payCheck.value === 'cartao_credito' && Boolean(debito_recorrente));
            enrollmentResult = await MatriculaService.createEnrollmentWithInvoice(conn, {
                alunoId,
                planoId: plano_id,
                diaVencimento: parsedDueDay.value,
                formaPagamento: payCheck.value,
                debitoRecorrente: debitoRec,
                dueDateMode: 'next_month_if_past'
            });
        }

        await conn.commit();

        notificationConfigService.dispatchEvent('novo_cadastro_aluno', {
            alunoId,
            variables: {
                nome: nome_completo.trim(),
                email: normalizedEmail,
                telefone: telefone_whatsapp.trim()
            },
            detalhes: [
                { label: 'Aluno', value: nome_completo.trim() },
                { label: 'E-mail', value: normalizedEmail },
                { label: 'WhatsApp', value: telefone_whatsapp.trim() }
            ]
        });

        res.status(201).json({
            success: true,
            message: 'Aluno cadastrado com sucesso!',
            id: alunoId,
            ...(enrollmentResult ? {
                matricula_id: enrollmentResult.matriculaId,
                fatura_id: enrollmentResult.faturaId || null,
                forma_pagamento: enrollmentResult.formaPagamento,
                debito_recorrente: enrollmentResult.debitoRecorrente
            } : {})
        });
    } catch (err) {
        if (conn) await conn.rollback().catch(() => { });
        console.error('Erro ao cadastrar aluno:', err);
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ success: false, error: 'CPF ou E-mail já cadastrado para outro aluno.' });
        }
        res.status(500).json({ success: false, error: 'Erro interno ao cadastrar aluno.' });
    } finally {
        if (conn) conn.release();
    }
});

// PUT /api/alunos/:id - Atualizar dados do aluno (admin e recepcao)
router.put('/:id', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { id } = req.params;
        const {
            nome_completo,
            cpf,
            data_nascimento,
            genero,
            email,
            senha,
            telefone_whatsapp,
            responsavel_nome,
            responsavel_cpf,
            responsavel_telefone,
            contato_emergencia_nome,
            contato_emergencia_fone,
            tipo_sanguineo,
            observacoes_medicas,
            foto_perfil_url,
            status,
            receber_whatsapp
        } = req.body;

        if (!nome_completo || !data_nascimento || !telefone_whatsapp) {
            return res.status(400).json({
                success: false,
                error: 'Nome completo, data de nascimento e WhatsApp são campos obrigatórios.'
            });
        }

        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
            return res.status(400).json({
                success: false,
                error: 'O e-mail do aluno é obrigatório e deve ser válido.'
            });
        }

        const receberWhatsappFlag = (receber_whatsapp === false || receber_whatsapp === 0 || receber_whatsapp === '0') ? 0 : 1;
        await whatsappService.ensureWhatsAppColumn();
        await studentStatusService.ensureStudentStatusSchema(pool);

        const [prevAlunoRows] = await pool.query(
            'SELECT status FROM alunos WHERE id = ? AND deleted_at IS NULL LIMIT 1',
            [id]
        );
        if (prevAlunoRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const prevStatus = String(prevAlunoRows[0].status || '').toLowerCase();
        const nextStatus = String(status || 'ativo').toLowerCase();
        const isReactivating = nextStatus === 'ativo' && ['inativo', 'trancado', 'bloqueado'].includes(prevStatus);

        const [result] = await pool.query(`
            UPDATE alunos SET
                nome_completo = ?,
                cpf = ?,
                data_nascimento = ?,
                genero = ?,
                email = ?,
                telefone_whatsapp = ?,
                receber_whatsapp = ?,
                responsavel_nome = ?,
                responsavel_cpf = ?,
                responsavel_telefone = ?,
                contato_emergencia_nome = ?,
                contato_emergencia_fone = ?,
                tipo_sanguineo = ?,
                observacoes_medicas = ?,
                foto_perfil_url = ?,
                status = ?
                ${isReactivating ? ', reativado_em = NOW()' : ''}
            WHERE id = ? AND deleted_at IS NULL
        `, [
            nome_completo.trim(),
            cpf ? cpf.trim() : null,
            data_nascimento,
            genero || 'Outro',
            normalizedEmail,
            (formatPhoneFlexible(telefone_whatsapp) || String(telefone_whatsapp).trim()).slice(0, 20),
            receberWhatsappFlag,
            responsavel_nome ? responsavel_nome.trim() : null,
            responsavel_cpf ? responsavel_cpf.trim() : null,
            responsavel_telefone ? (formatPhoneFlexible(responsavel_telefone) || String(responsavel_telefone).trim()).slice(0, 20) : null,
            contato_emergencia_nome ? contato_emergencia_nome.trim() : null,
            contato_emergencia_fone ? (formatPhoneFlexible(contato_emergencia_fone) || String(contato_emergencia_fone).trim()).slice(0, 20) : null,
            tipo_sanguineo || null,
            observacoes_medicas ? observacoes_medicas.trim() : null,
            foto_perfil_url || null,
            status || 'ativo',
            id
        ]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        await pool.query('UPDATE usuarios_alunos SET email = ? WHERE aluno_id = ?', [normalizedEmail, id]);

        res.json({ success: true, message: 'Dados do aluno atualizados com sucesso!' });
    } catch (err) {
        console.error('Erro ao atualizar aluno:', err);
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ success: false, error: 'CPF ou E-mail já utilizado por outro aluno.' });
        }
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar dados do aluno.' });
    }
});

// PATCH /api/alunos/:id/status - Alterar status rápido (admin e recepcao)
router.patch('/:id/status', authenticateToken, authorizeRoles('admin', 'recepcao'), async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        const allowed = ['ativo', 'inativo', 'trancado', 'bloqueado', 'experimental'];
        if (!allowed.includes(status)) {
            return res.status(400).json({ success: false, error: 'Status inválido.' });
        }

        const [result] = await pool.query('UPDATE alunos SET status = ? WHERE id = ? AND deleted_at IS NULL', [status, id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        if (status === 'bloqueado' || status === 'inativo') {
            revokeUserSessions(`aluno:${Number(id)}`);
            await pool.query(
                'UPDATE sessoes_usuarios SET revogado = 1 WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)',
                [id]
            ).catch(() => { });
        }

        notificationConfigService.dispatchEvent('status_matricula_alterado', {
            alunoId: Number(id),
            variables: {
                status: String(status).toUpperCase(),
                detalhe: 'Status cadastral atualizado pela administração.'
            },
            detalhes: [
                { label: 'Status Cadastral', value: String(status).toUpperCase() }
            ]
        });

        res.json({ success: true, message: `Status do aluno alterado para ${status}.` });
    } catch (err) {
        console.error('Erro ao alterar status:', err);
        res.status(500).json({ success: false, error: 'Erro ao alterar status.' });
    }
});

// POST /api/alunos/:id/graduacoes - Lançar nova graduação / promoção (admin e professor)
router.post('/:id/graduacoes', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const aluno_id = req.params.id;
        const { modalidade_id, graduacao_nivel_id, professor_avaliador_id, data_graduacao, observacoes } = req.body;

        if (!modalidade_id || !graduacao_nivel_id) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'Modalidade e nível de graduação são obrigatórios.' });
        }

        // Desmarca graduação atual anterior para esta modalidade
        await conn.query(`
            UPDATE aluno_graduacoes 
            SET atual = 0 
            WHERE aluno_id = ? AND modalidade_id = ?
        `, [aluno_id, modalidade_id]);

        // Insere nova graduação como atual
        await conn.query(`
            INSERT INTO aluno_graduacoes (
                aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, professor_avaliador_id, observacoes, atual
            ) VALUES (?, ?, ?, ?, ?, ?, 1)
        `, [
            aluno_id,
            modalidade_id,
            graduacao_nivel_id,
            data_graduacao || new Date().toISOString().slice(0, 10),
            professor_avaliador_id || null,
            observacoes || null
        ]);

        // Inicializa as especificações da nova graduação em aluno_avaliacoes_graduacao
        const [nivelRows] = await conn.query('SELECT nome, requisitos_lista_json, total_itens, porcentagem_minima FROM graduacoes_niveis WHERE id = ?', [graduacao_nivel_id]);
        if (nivelRows.length > 0) {
            let reqs = [];
            try {
                if (nivelRows[0].requisitos_lista_json) {
                    reqs = typeof nivelRows[0].requisitos_lista_json === 'string'
                        ? JSON.parse(nivelRows[0].requisitos_lista_json)
                        : nivelRows[0].requisitos_lista_json;
                }
            } catch {
                reqs = [];
            }
            if (!Array.isArray(reqs) || reqs.length === 0) {
                reqs = ['Base e Postura', 'Fundamentos Técnicos', 'Aplicação Prática', 'Sparring / Rolamento', 'Conduta Marcial'];
            }
            const novosItens = reqs.map(item => ({ item: String(item).trim(), nota: 0 }));
            const totalPossivel = novosItens.length * 5;

            await conn.query(`
                INSERT INTO aluno_avaliacoes_graduacao (
                    aluno_id, modalidade_id, graduacao_nivel_id, professor_id, itens_avaliados_json, total_pontos_obtidos, total_pontos_possiveis, percentual_obtido, apto, data_avaliacao
                ) VALUES (?, ?, ?, ?, ?, 0, ?, 0.00, 0, NOW())
                ON DUPLICATE KEY UPDATE
                    graduacao_nivel_id = VALUES(graduacao_nivel_id),
                    professor_id = VALUES(professor_id),
                    itens_avaliados_json = VALUES(itens_avaliados_json),
                    total_pontos_obtidos = 0,
                    total_pontos_possiveis = VALUES(total_pontos_possiveis),
                    percentual_obtido = 0.00,
                    apto = 0,
                    data_avaliacao = NOW()
            `, [aluno_id, modalidade_id, graduacao_nivel_id, professor_avaliador_id || null, JSON.stringify(novosItens), totalPossivel]);
        }

        await conn.commit();

        const novaGradNome = nivelRows[0]?.nome || 'Nova Graduação';
        notificationConfigService.dispatchEvent('promocao_graduacao', {
            alunoId: Number(aluno_id),
            variables: { graduacao: novaGradNome },
            detalhes: [{ label: 'Nova Graduação', value: novaGradNome }]
        });

        res.json({ success: true, message: 'Graduação lançada e atualizada com sucesso!' });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao lançar graduação:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao registrar graduação.' });
    } finally {
        conn.release();
    }
});

// POST /api/alunos/:id/avaliacoes-graduacao - Lançar / Atualizar notas da avaliação técnica (admin e professor)
router.post('/:id/avaliacoes-graduacao', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const aluno_id = req.params.id;
        const { modalidade_id, graduacao_nivel_id, itens_avaliados, observacoes } = req.body;

        if (!modalidade_id || !graduacao_nivel_id || !Array.isArray(itens_avaliados)) {
            return res.status(400).json({ success: false, error: 'Dados incompletos para registrar avaliação.' });
        }

        const [niveis] = await pool.query(
            'SELECT porcentagem_minima FROM graduacoes_niveis WHERE id = ? AND modalidade_id = ?',
            [graduacao_nivel_id, modalidade_id]
        );
        if (niveis.length === 0) {
            return res.status(404).json({ success: false, error: 'Nível de graduação não encontrado para esta modalidade.' });
        }

        const minPct = Number(niveis[0].porcentagem_minima) || 70.00;

        let totalPontosObtidos = 0;
        const cleanedItens = itens_avaliados.map(i => {
            const nota = Math.min(Math.max(parseInt(i.nota, 10) || 0, 0), 5);
            totalPontosObtidos += nota;
            return {
                item: String(i.item || '').trim(),
                nota
            };
        });

        const totalPontosPossiveis = cleanedItens.length * 5;
        const percentualObtido = totalPontosPossiveis > 0
            ? parseFloat(((totalPontosObtidos / totalPontosPossiveis) * 100).toFixed(2))
            : 0;

        const apto = percentualObtido >= minPct ? 1 : 0;
        const professorId = req.user && req.user.id ? req.user.id : null;

        await pool.query(`
            INSERT INTO aluno_avaliacoes_graduacao (
                aluno_id, modalidade_id, graduacao_nivel_id, professor_id,
                itens_avaliados_json, total_pontos_obtidos, total_pontos_possiveis,
                percentual_obtido, apto, observacoes_professor, data_avaliacao
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
            ON DUPLICATE KEY UPDATE
                professor_id = VALUES(professor_id),
                itens_avaliados_json = VALUES(itens_avaliados_json),
                total_pontos_obtidos = VALUES(total_pontos_obtidos),
                total_pontos_possiveis = VALUES(total_pontos_possiveis),
                percentual_obtido = VALUES(percentual_obtido),
                apto = VALUES(apto),
                observacoes_professor = VALUES(observacoes_professor),
                data_avaliacao = NOW()
        `, [
            aluno_id,
            modalidade_id,
            graduacao_nivel_id,
            professorId,
            JSON.stringify(cleanedItens),
            totalPontosObtidos,
            totalPontosPossiveis,
            percentualObtido,
            apto,
            observacoes ? String(observacoes).trim() : null
        ]);

        const obsTexto = req.body?.observacoes ? String(req.body.observacoes).trim() : '';
        notificationConfigService.dispatchEvent('avaliacao_graduacao', {
            alunoId: Number(req.params.id),
            variables: {
                percentual: String(percentualObtido),
                minimo: String(minPct),
                status: apto ? 'APTO para Graduação' : 'Em Evolução',
                observacoes: obsTexto ? `📝 Obs: ${obsTexto}` : ''
            },
            detalhes: [
                { label: 'Aproveitamento', value: `${percentualObtido}%` },
                { label: 'Mínimo Exigido', value: `${minPct}%` },
                { label: 'Status', value: apto ? 'APTO para Graduação' : 'Em Evolução' },
                { label: 'Observações', value: obsTexto }
            ]
        });

        res.json({
            success: true,
            message: apto
                ? `Avaliação salva! Aluno com aproveitamento de ${percentualObtido}% - APTO para a próxima fase!`
                : `Avaliação salva! Aluno com aproveitamento de ${percentualObtido}% (Mínimo exigido: ${minPct}%).`,
            data: {
                total_pontos_obtidos: totalPontosObtidos,
                total_pontos_possiveis: totalPontosPossiveis,
                percentual_obtido: percentualObtido,
                porcentagem_minima: minPct,
                apto
            }
        });
    } catch (err) {
        console.error('Erro ao salvar avaliação de graduação:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar avaliação.' });
    }
});

// POST /api/alunos/:id/avaliacoes-desempenho - Registrar Avaliação Técnica Gamificada (RPG Multi-Modalidade)
router.post('/:id/avaliacoes-desempenho', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        if (isNaN(alunoId) || alunoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
        }

        const rpgFormulariosService = require('../services/rpgFormulariosService');
        await rpgFormulariosService.ensureRpgFormulariosSchema(pool);

        let questionnaire = null;
        if (req.body && req.body.formulario_id !== undefined && req.body.formulario_id !== null && String(req.body.formulario_id).trim() !== '') {
            const formularioId = parseInt(req.body.formulario_id, 10);
            if (isNaN(formularioId) || formularioId <= 0) {
                return res.status(400).json({ success: false, error: 'ID de questionário RPG inválido.' });
            }
            questionnaire = await rpgFormulariosService.getFormularioById(pool, formularioId);
            if (!questionnaire) {
                return res.status(404).json({ success: false, error: 'Questionário RPG selecionado não encontrado.' });
            }
        }

        const evalRes = rpgEvaluationService.evaluateRpgPayload(req.body || {}, { questionnaire });
        if (!evalRes.valid) {
            return res.status(400).json({ success: false, error: evalRes.error });
        }

        const parsed = evalRes.data;
        const professorId = req.user && req.user.id ? req.user.id : null;

        // Verifica insígnias já desbloqueadas antes desta avaliação para notificar apenas novidades
        let prevUnlockedBadgeIds = new Set();
        try {
            const [prevRpgRows] = await pool.query(`
                SELECT modelo_avaliacao, apto_sparring, score_total, criterios_json
                FROM aluno_avaliacoes_desempenho
                WHERE aluno_id = ? AND modelo_avaliacao = 'rpg'
                ORDER BY data_avaliacao DESC, id DESC
                LIMIT 1
            `, [alunoId]);
            if (prevRpgRows.length > 0) {
                const prevNorm = rpgEvaluationService.normalizeRpgRow(prevRpgRows[0]);
                (prevNorm.badges_desbloqueadas || []).forEach(b => prevUnlockedBadgeIds.add(b.id));
            }
        } catch {
            // não bloqueia registro
        }

        const [result] = await pool.query(`
            INSERT INTO aluno_avaliacoes_desempenho (
                aluno_id, professor_id, data_avaliacao, modelo_avaliacao, formulario_id, formulario_nome, apto_sparring,
                score_inteligencia, score_destreza, score_agilidade, score_forca, score_vitalidade,
                score_total, rank_combate, rank_titulo, criterios_json,
                nota_clinch, nota_socos, nota_chutes, nota_postura, nota_clinch_sparring, nota_condicionamento,
                observacoes
            ) VALUES (?, ?, ?, 'rpg', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            alunoId,
            professorId,
            parsed.data_avaliacao,
            parsed.formulario_id,
            parsed.formulario_nome,
            parsed.apto_sparring ? 1 : 0,
            parsed.score_inteligencia,
            parsed.score_destreza,
            parsed.score_agilidade,
            parsed.score_forca,
            parsed.score_vitalidade,
            parsed.score_total,
            parsed.rank_combate,
            parsed.rank_titulo,
            JSON.stringify(parsed.criterios_json_payload || { ...parsed.criterios, _escala_max: rpgEvaluationService.RPG_CRITERIA_MAX }),
            parsed.legacy.nota_clinch,
            parsed.legacy.nota_socos,
            parsed.legacy.nota_chutes,
            parsed.legacy.nota_postura,
            parsed.legacy.nota_clinch_sparring,
            parsed.legacy.nota_condicionamento,
            parsed.observacoes_instrutor
        ]);

        const obsText = parsed.observacoes_instrutor;
        const sparringLabel = parsed.apto_sparring
            ? 'Sim (Apto)'
            : `Não (Simulado Controlado - máx. ${rpgEvaluationService.RPG_SPARRING_CAP})`;
        const dataFmt = parsed.data_avaliacao
            ? new Date(parsed.data_avaliacao).toLocaleDateString('pt-BR', { timeZone: 'UTC' })
            : '';

        notificationConfigService.dispatchEvent('avaliacao_desempenho', {
            alunoId: Number(req.params.id),
            variables: {
                rank: parsed.rank_combate,
                rank_titulo: parsed.rank_titulo,
                score_total: String(parsed.score_total),
                apto_sparring: sparringLabel,
                inteligencia: String(parsed.score_inteligencia),
                destreza: String(parsed.score_destreza),
                agilidade: String(parsed.score_agilidade),
                forca: String(parsed.score_forca),
                vitalidade: String(parsed.score_vitalidade),
                clinch: String(parsed.legacy.nota_clinch),
                socos: String(parsed.legacy.nota_socos),
                chutes: String(parsed.legacy.nota_chutes),
                postura: String(parsed.legacy.nota_postura),
                observacoes: obsText ? `📝 Obs: ${obsText}` : ''
            },
            detalhes: [
                { label: 'Questionário / Modalidade', value: parsed.formulario_nome },
                { label: 'Data da Avaliação', value: dataFmt },
                { label: 'Rank / Pontuação', value: `Rank ${parsed.rank_combate} (${parsed.rank_titulo}) — ${parsed.score_total}/100` },
                { label: 'Apto para Sparring', value: sparringLabel },
                { label: 'Inteligência', value: `${parsed.score_inteligencia}/20` },
                { label: 'Destreza', value: `${parsed.score_destreza}/20` },
                { label: 'Agilidade', value: `${parsed.score_agilidade}/20` },
                { label: 'Força', value: `${parsed.score_forca}/20` },
                { label: 'Vitalidade', value: `${parsed.score_vitalidade}/20` },
                { label: 'Observações', value: obsText || '' }
            ]
        });

        const normalizedSaved = rpgEvaluationService.normalizeRpgRow({
            id: result.insertId,
            aluno_id: alunoId,
            professor_id: professorId,
            ...parsed,
            criterios_json: parsed.criterios_json_payload,
            observacoes: obsText
        });

        // Dispara notificação de conquista caso alguma nova insígnia RPG tenha sido desbloqueada
        const novasInsignias = (normalizedSaved.badges_desbloqueadas || []).filter(b => !prevUnlockedBadgeIds.has(b.id));
        if (novasInsignias.length > 0) {
            const nomesBadges = novasInsignias.map(b => `${b.icone || '🏅'} ${b.nome}`).join(', ');
            const profNome = (req.user && req.user.nome) ? req.user.nome : 'Equipe PRO COMBATE';
            Promise.resolve(
                notificationConfigService.dispatchEvent('conquista_desbloqueada', {
                    alunoId,
                    variables: {
                        conquista: nomesBadges,
                        categoria: 'Insígnia RPG',
                        descricao: novasInsignias.map(b => b.requisito).filter(Boolean).slice(0, 2).join(' | '),
                        professor: profNome,
                        data: dataFmt
                    },
                    detalhes: [
                        { label: 'Novas Insígnias', value: nomesBadges },
                        { label: 'Categoria', value: 'Insígnia RPG (Avaliação Técnica)' },
                        { label: 'Avaliador', value: profNome },
                        { label: 'Data', value: dataFmt }
                    ]
                })
            ).catch((notifErr) => {
                console.warn('[Conquistas] Aviso ao notificar nova insígnia RPG:', notifErr.message);
            });
        }

        res.status(201).json({
            success: true,
            message: parsed.trava_sparring_aplicada
                ? `Avaliação RPG salva (Rank ${parsed.rank_combate} • ${parsed.score_total}/100). Critérios de sparring ajustados ao teto ${rpgEvaluationService.RPG_SPARRING_CAP}.`
                : `Avaliação Técnica RPG registrada com sucesso (Rank ${parsed.rank_combate} • ${parsed.score_total}/100)!`,
            data: normalizedSaved
        });
    } catch (err) {
        console.error('Erro ao salvar avaliação técnica RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar avaliação técnica RPG.' });
    }
});

// GET /api/alunos/:id/avaliacoes-desempenho - Listar avaliações técnicas RPG e histórico (equipe)
router.get('/:id/avaliacoes-desempenho', authenticateToken, authorizeRoles('admin', 'professor', 'recepcao'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        if (isNaN(alunoId) || alunoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
        }

        const [rows] = await pool.query(`
            SELECT aad.*, ue.nome AS professor_nome
            FROM aluno_avaliacoes_desempenho aad
            LEFT JOIN usuarios_equipe ue ON ue.id = aad.professor_id
            WHERE aad.aluno_id = ?
            ORDER BY aad.data_avaliacao DESC, aad.id DESC
        `, [alunoId]);

        res.json({
            success: true,
            data: rows.map(r => rpgEvaluationService.normalizeRpgRow(r))
        });
    } catch (err) {
        console.error('Erro ao buscar avaliações técnicas:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao consultar avaliações técnicas.' });
    }
});

// POST /api/alunos/:id/conquistas-professor - Conceder conquista de luta/honraria ao atleta
router.post('/:id/conquistas-professor', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        if (isNaN(alunoId) || alunoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
        }

        const validation = conquistasService.validateProfessorAchievementPayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        const [alunoRows] = await pool.query(
            'SELECT id FROM alunos WHERE id = ? AND deleted_at IS NULL LIMIT 1',
            [alunoId]
        );
        if (alunoRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const d = validation.data;
        const professorId = req.user && req.user.id ? Number(req.user.id) : null;

        const [result] = await pool.query(`
            INSERT INTO aluno_conquistas_manuais (
                aluno_id, professor_id, codigo_preset, titulo, descricao, icone, categoria, cor_hex, data_conquista
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            alunoId,
            professorId,
            d.codigo_preset,
            d.titulo,
            d.descricao,
            d.icone,
            d.categoria,
            d.cor_hex,
            d.data_conquista
        ]);

        const [insertedRows] = await pool.query(`
            SELECT acm.*, ue.nome AS professor_nome
            FROM aluno_conquistas_manuais acm
            LEFT JOIN usuarios_equipe ue ON ue.id = acm.professor_id
            WHERE acm.id = ?
            LIMIT 1
        `, [result.insertId]);

        let savedModel = null;
        if (req.body?.salvar_modelo === true) {
            try {
                const [modRes] = await pool.query(`
                    INSERT INTO conquistas_modelos_custom (titulo, descricao, icone, categoria, cor_hex, criado_por)
                    VALUES (?, ?, ?, ?, ?, ?)
                `, [d.titulo, d.descricao, d.icone, d.categoria, d.cor_hex, professorId]);
                savedModel = conquistasService.normalizeCustomTemplateRow({ id: modRes.insertId, ...d });
            } catch (modErr) {
                console.warn('[Conquistas] Aviso ao salvar modelo reutilizável:', modErr.message);
            }
        }

        const normalizedConquista = conquistasService.normalizeProfessorAchievementRow(
            insertedRows[0] || { id: result.insertId, aluno_id: alunoId, professor_nome: req.user?.nome, ...d }
        );
        const dataFmtConq = normalizedConquista.data_conquista
            ? new Date(`${normalizedConquista.data_conquista}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' })
            : '';
        const conquistaIconText = conquistasService.isImageIconUrl(normalizedConquista.icone)
            ? '🏅'
            : normalizedConquista.icone;

        Promise.resolve(
            notificationConfigService.dispatchEvent('conquista_desbloqueada', {
                alunoId,
                variables: {
                    conquista: `${conquistaIconText} ${normalizedConquista.titulo}`,
                    categoria: normalizedConquista.categoria,
                    descricao: normalizedConquista.descricao,
                    professor: normalizedConquista.professor_nome,
                    data: dataFmtConq
                },
                detalhes: [
                    { label: 'Conquista', value: `${conquistaIconText} ${normalizedConquista.titulo}` },
                    { label: 'Categoria', value: normalizedConquista.categoria },
                    { label: 'Descrição', value: normalizedConquista.descricao },
                    { label: 'Concedida por', value: normalizedConquista.professor_nome },
                    { label: 'Data', value: dataFmtConq }
                ]
            })
        ).catch((notifErr) => {
            console.warn('[Conquistas] Aviso ao notificar nova conquista:', notifErr.message);
        });

        res.status(201).json({
            success: true,
            data: normalizedConquista,
            modelo_salvo: savedModel,
            message: 'Conquista de luta adicionada ao perfil do atleta!'
        });
    } catch (err) {
        console.error('Erro ao conceder conquista do professor:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao salvar conquista do atleta.' });
    }
});

// PUT /api/alunos/:id/conquistas-professor/:conquistaId - Editar conquista concedida ao atleta
router.put('/:id/conquistas-professor/:conquistaId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        const conquistaId = parseInt(req.params.conquistaId, 10);
        if (isNaN(alunoId) || alunoId <= 0 || isNaN(conquistaId) || conquistaId <= 0) {
            return res.status(400).json({ success: false, error: 'Parâmetros inválidos.' });
        }

        const validation = conquistasService.validateProfessorAchievementPayload(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ success: false, error: validation.error });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const d = validation.data;

        const [result] = await pool.query(`
            UPDATE aluno_conquistas_manuais
            SET codigo_preset = ?, titulo = ?, descricao = ?, icone = ?, categoria = ?, cor_hex = ?, data_conquista = ?
            WHERE id = ? AND aluno_id = ?
        `, [d.codigo_preset, d.titulo, d.descricao, d.icone, d.categoria, d.cor_hex, d.data_conquista, conquistaId, alunoId]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Conquista não encontrada para este aluno.' });
        }

        const [rows] = await pool.query(`
            SELECT acm.*, ue.nome AS professor_nome
            FROM aluno_conquistas_manuais acm
            LEFT JOIN usuarios_equipe ue ON ue.id = acm.professor_id
            WHERE acm.id = ? AND acm.aluno_id = ?
            LIMIT 1
        `, [conquistaId, alunoId]);

        res.json({
            success: true,
            data: conquistasService.normalizeProfessorAchievementRow(rows[0] || { id: conquistaId, aluno_id: alunoId, ...d }),
            message: 'Conquista de luta atualizada com sucesso!'
        });
    } catch (err) {
        console.error('Erro ao atualizar conquista do professor:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar conquista do atleta.' });
    }
});

// DELETE /api/alunos/:id/conquistas-professor/:conquistaId - Remover conquista concedida pelo professor
router.delete('/:id/conquistas-professor/:conquistaId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        const conquistaId = parseInt(req.params.conquistaId, 10);
        if (isNaN(alunoId) || alunoId <= 0 || isNaN(conquistaId) || conquistaId <= 0) {
            return res.status(400).json({ success: false, error: 'Parâmetros inválidos.' });
        }

        await conquistasService.ensureProfessorAchievementsSchema(pool);
        const [result] = await pool.query(
            'DELETE FROM aluno_conquistas_manuais WHERE id = ? AND aluno_id = ?',
            [conquistaId, alunoId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Conquista não encontrada para este aluno.' });
        }

        res.json({ success: true, message: 'Conquista removida com sucesso.' });
    } catch (err) {
        console.error('Erro ao remover conquista do professor:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao remover conquista.' });
    }
});

// PUT /api/alunos/:id/avaliacoes-desempenho/:evalId - Editar Avaliação Técnica RPG existente
router.put('/:id/avaliacoes-desempenho/:evalId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        const evalId = parseInt(req.params.evalId, 10);

        if (isNaN(alunoId) || alunoId <= 0 || isNaN(evalId) || evalId <= 0) {
            return res.status(400).json({ success: false, error: 'Parâmetros inválidos.' });
        }

        const rpgFormulariosService = require('../services/rpgFormulariosService');
        await rpgFormulariosService.ensureRpgFormulariosSchema(pool);

        const [existingRows] = await pool.query(
            'SELECT * FROM aluno_avaliacoes_desempenho WHERE id = ? AND aluno_id = ? LIMIT 1',
            [evalId, alunoId]
        );
        if (existingRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Avaliação não encontrada para este aluno.' });
        }

        const existingRow = existingRows[0];
        if (String(existingRow.modelo_avaliacao || '').toLowerCase() !== 'rpg') {
            return res.status(400).json({ success: false, error: 'Apenas avaliações no modelo RPG podem ser editadas.' });
        }

        const existingNorm = rpgEvaluationService.normalizeRpgRow(existingRow);
        const body = req.body || {};

        let questionnaire = null;
        const useOriginalSnapshot = body.use_original_snapshot === true || body.use_original_snapshot === 'true';

        if (!useOriginalSnapshot && body.formulario_id !== undefined && body.formulario_id !== null && String(body.formulario_id).trim() !== '') {
            const formularioId = parseInt(body.formulario_id, 10);
            if (isNaN(formularioId) || formularioId <= 0) {
                return res.status(400).json({ success: false, error: 'ID de questionário RPG inválido.' });
            }
            questionnaire = await rpgFormulariosService.getFormularioById(pool, formularioId);
            if (!questionnaire) {
                if (
                    existingNorm.formulario_id &&
                    Number(existingNorm.formulario_id) === formularioId &&
                    Array.isArray(existingNorm.criterios_definicao) &&
                    existingNorm.criterios_definicao.length > 0
                ) {
                    questionnaire = {
                        id: existingNorm.formulario_id,
                        nome: existingNorm.formulario_nome,
                        modalidade_id: existingNorm.modalidade_id,
                        modalidade_nome: existingNorm.modalidade_nome,
                        criterios: existingNorm.criterios_definicao
                    };
                } else {
                    return res.status(404).json({ success: false, error: 'Questionário RPG selecionado não encontrado.' });
                }
            }
        } else if (Array.isArray(existingNorm.criterios_definicao) && existingNorm.criterios_definicao.length > 0) {
            questionnaire = {
                id: existingNorm.formulario_id || null,
                nome: existingNorm.formulario_nome || 'Muay Thai — Oficial (Padrão)',
                modalidade_id: existingNorm.modalidade_id || null,
                modalidade_nome: existingNorm.modalidade_nome || null,
                criterios: existingNorm.criterios_definicao
            };
        }

        const evalRes = rpgEvaluationService.evaluateRpgPayload(body, { questionnaire });
        if (!evalRes.valid) {
            return res.status(400).json({ success: false, error: evalRes.error });
        }

        const parsed = evalRes.data;

        await pool.query(`
            UPDATE aluno_avaliacoes_desempenho
            SET data_avaliacao = ?,
                formulario_id = ?,
                formulario_nome = ?,
                apto_sparring = ?,
                score_inteligencia = ?,
                score_destreza = ?,
                score_agilidade = ?,
                score_forca = ?,
                score_vitalidade = ?,
                score_total = ?,
                rank_combate = ?,
                rank_titulo = ?,
                criterios_json = ?,
                nota_clinch = ?,
                nota_socos = ?,
                nota_chutes = ?,
                nota_postura = ?,
                nota_clinch_sparring = ?,
                nota_condicionamento = ?,
                observacoes = ?
            WHERE id = ? AND aluno_id = ?
        `, [
            parsed.data_avaliacao,
            parsed.formulario_id,
            parsed.formulario_nome,
            parsed.apto_sparring ? 1 : 0,
            parsed.score_inteligencia,
            parsed.score_destreza,
            parsed.score_agilidade,
            parsed.score_forca,
            parsed.score_vitalidade,
            parsed.score_total,
            parsed.rank_combate,
            parsed.rank_titulo,
            JSON.stringify(parsed.criterios_json_payload || { ...parsed.criterios, _escala_max: rpgEvaluationService.RPG_CRITERIA_MAX }),
            parsed.legacy.nota_clinch,
            parsed.legacy.nota_socos,
            parsed.legacy.nota_chutes,
            parsed.legacy.nota_postura,
            parsed.legacy.nota_clinch_sparring,
            parsed.legacy.nota_condicionamento,
            parsed.observacoes_instrutor,
            evalId,
            alunoId
        ]);

        const [updatedRows] = await pool.query(`
            SELECT aad.*, ue.nome AS professor_nome
            FROM aluno_avaliacoes_desempenho aad
            LEFT JOIN usuarios_equipe ue ON ue.id = aad.professor_id
            WHERE aad.id = ? AND aad.aluno_id = ?
            LIMIT 1
        `, [evalId, alunoId]);

        const normalizedUpdated = updatedRows.length > 0
            ? rpgEvaluationService.normalizeRpgRow(updatedRows[0])
            : rpgEvaluationService.normalizeRpgRow({
                id: evalId,
                aluno_id: alunoId,
                professor_id: existingRow.professor_id,
                ...parsed,
                criterios_json: parsed.criterios_json_payload,
                observacoes: parsed.observacoes_instrutor
            });

        res.json({
            success: true,
            message: parsed.trava_sparring_aplicada
                ? `Avaliação RPG atualizada (Rank ${parsed.rank_combate} • ${parsed.score_total}/100). Critérios de sparring ajustados ao teto ${rpgEvaluationService.RPG_SPARRING_CAP}.`
                : `Avaliação RPG atualizada com sucesso (Rank ${parsed.rank_combate} • ${parsed.score_total}/100)!`,
            data: normalizedUpdated
        });
    } catch (err) {
        console.error('Erro ao atualizar avaliação técnica RPG:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao atualizar avaliação técnica RPG.' });
    }
});

// DELETE /api/alunos/:id/avaliacoes-desempenho/:evalId - Excluir avaliação de desempenho
router.delete('/:id/avaliacoes-desempenho/:evalId', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        const evalId = parseInt(req.params.evalId, 10);

        if (isNaN(alunoId) || isNaN(evalId)) {
            return res.status(400).json({ success: false, error: 'Parâmetros inválidos.' });
        }

        const [result] = await pool.query(
            'DELETE FROM aluno_avaliacoes_desempenho WHERE id = ? AND aluno_id = ?',
            [evalId, alunoId]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, error: 'Avaliação não encontrada para este aluno.' });
        }

        res.json({ success: true, message: 'Avaliação de desempenho removida com sucesso.' });
    } catch (err) {
        console.error('Erro ao remover avaliação de desempenho:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao excluir avaliação de desempenho.' });
    }
});

// POST /api/alunos/:id/aprovar-promocao - Promover aluno aprovado para a próxima graduação
router.post('/:id/aprovar-promocao', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const aluno_id = req.params.id;
        const { modalidade_id, graduacao_nivel_id, observacoes } = req.body;

        if (!modalidade_id || !graduacao_nivel_id) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'Modalidade e nível atual são obrigatórios.' });
        }

        const [gradAtual] = await conn.query(`
            SELECT ag.id, gn.ordem_hierarquica, gn.nome AS nivel_nome
            FROM aluno_graduacoes ag
            JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
            WHERE ag.aluno_id = ? AND ag.modalidade_id = ? AND ag.graduacao_nivel_id = ? AND ag.atual = 1
        `, [aluno_id, modalidade_id, graduacao_nivel_id]);

        if (gradAtual.length === 0) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O aluno não possui esta graduação ativa no momento.' });
        }

        const [proximos] = await conn.query(`
            SELECT id, nome, ordem_hierarquica, requisitos_lista_json, total_itens, porcentagem_minima
            FROM graduacoes_niveis
            WHERE modalidade_id = ? AND ordem_hierarquica > ?
            ORDER BY ordem_hierarquica ASC
            LIMIT 1
        `, [modalidade_id, gradAtual[0].ordem_hierarquica]);

        if (proximos.length === 0) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O aluno já atingiu o nível mais alto desta modalidade!' });
        }

        const proxNivel = proximos[0];
        const professorId = req.user && req.user.id ? req.user.id : null;

        await conn.query(`
            UPDATE aluno_graduacoes 
            SET atual = 0 
            WHERE aluno_id = ? AND modalidade_id = ?
        `, [aluno_id, modalidade_id]);

        await conn.query(`
            INSERT INTO aluno_graduacoes (
                aluno_id, modalidade_id, graduacao_nivel_id, data_graduacao, professor_avaliador_id, observacoes, atual
            ) VALUES (?, ?, ?, CURDATE(), ?, ?, 1)
        `, [
            aluno_id,
            modalidade_id,
            proxNivel.id,
            professorId,
            observacoes || `Aprovado por mérito técnico na fase anterior (${gradAtual[0].nivel_nome}).`
        ]);

        let reqList = [];
        try {
            if (proxNivel.requisitos_lista_json) {
                reqList = typeof proxNivel.requisitos_lista_json === 'string'
                    ? JSON.parse(proxNivel.requisitos_lista_json)
                    : proxNivel.requisitos_lista_json;
            }
        } catch { }
        if (!Array.isArray(reqList) || reqList.length === 0) {
            reqList = ['Base e postura', 'Fundamentos técnicos', 'Aplicação prática', 'Defesa e bloqueio', 'Conduta marcial'];
        }
        const novosItens = reqList.map(item => ({ item: String(item).trim(), nota: 0 }));
        const totalPossivel = novosItens.length * 5;

        await conn.query(`
            INSERT INTO aluno_avaliacoes_graduacao (
                aluno_id, modalidade_id, graduacao_nivel_id, itens_avaliados_json, total_pontos_obtidos, total_pontos_possiveis, percentual_obtido, apto
            ) VALUES (?, ?, ?, ?, 0, ?, 0.00, 0)
            ON DUPLICATE KEY UPDATE
                graduacao_nivel_id = VALUES(graduacao_nivel_id),
                itens_avaliados_json = VALUES(itens_avaliados_json),
                total_pontos_obtidos = 0,
                total_pontos_possiveis = VALUES(total_pontos_possiveis),
                percentual_obtido = 0.00,
                apto = 0
        `, [aluno_id, modalidade_id, proxNivel.id, JSON.stringify(novosItens), totalPossivel]);

        await conn.commit();

        notificationConfigService.dispatchEvent('promocao_graduacao', {
            alunoId: Number(req.params.id),
            variables: { graduacao: proxNivel.nome },
            detalhes: [
                { label: 'Nova Graduação', value: proxNivel.nome }
            ]
        });

        res.json({
            success: true,
            message: `Graduação aprovada com sucesso! Aluno promovido para "${proxNivel.nome}".`,
            data: {
                nova_graduacao: proxNivel
            }
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao aprovar promoção de graduação:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao aprovar promoção.' });
    } finally {
        conn.release();
    }
});

// POST /api/alunos/:id/retroceder-graduacao - Desfaz promoção indevida e restaura faixa anterior (admin e professor)
router.post('/:id/retroceder-graduacao', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    const conn = await pool.getConnection();
    try {
        const alunoId = parseInt(req.params.id, 10);
        const modalidadeId = parseInt(req.body?.modalidade_id, 10);
        const graduacaoIdParam = req.body?.graduacao_id ? parseInt(req.body.graduacao_id, 10) : null;
        const rawMotivo = typeof req.body?.motivo === 'string' ? req.body.motivo.trim().substring(0, 255) : '';

        if (!Number.isInteger(alunoId) || alunoId <= 0 || !Number.isInteger(modalidadeId) || modalidadeId <= 0) {
            return res.status(400).json({
                success: false,
                error: 'ID de aluno e modalidade válidos são obrigatórios para retroceder a graduação.'
            });
        }

        await conn.beginTransaction();

        const [alunoRows] = await conn.query(
            'SELECT id FROM alunos WHERE id = ? AND deleted_at IS NULL LIMIT 1',
            [alunoId]
        );
        if (alunoRows.length === 0) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const [historyRows] = await conn.query(`
            SELECT ag.id, ag.graduacao_nivel_id, ag.data_graduacao, ag.atual,
                   gn.nome AS nivel_nome, gn.ordem_hierarquica,
                   gn.cor_hex_primaria, gn.cor_hex_secundaria
            FROM aluno_graduacoes ag
            JOIN graduacoes_niveis gn ON gn.id = ag.graduacao_nivel_id
            WHERE ag.aluno_id = ? AND ag.modalidade_id = ?
            ORDER BY ag.atual DESC, ag.data_graduacao DESC, ag.id DESC
            FOR UPDATE
        `, [alunoId, modalidadeId]);

        const currentActive = historyRows.find(r => Number(r.atual) === 1);
        if (!currentActive) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: 'O aluno não possui graduação ativa nesta modalidade.' });
        }

        if (graduacaoIdParam && Number(currentActive.id) !== Number(graduacaoIdParam)) {
            await conn.rollback();
            return res.status(409).json({
                success: false,
                error: 'A graduação atual foi alterada por outra ação. Atualize o dossiê antes de retroceder.'
            });
        }

        const [levelsForModality] = await conn.query(`
            SELECT id, nome, ordem_hierarquica, cor_hex_primaria, cor_hex_secundaria
            FROM graduacoes_niveis
            WHERE modalidade_id = ?
            ORDER BY ordem_hierarquica ASC, id ASC
        `, [modalidadeId]);

        const plan = examEligibilityService.resolveGraduationRollbackPlan({
            historyForModality: historyRows,
            levelsForModality
        });

        if (!plan.allowed) {
            await conn.rollback();
            return res.status(400).json({ success: false, error: plan.error });
        }

        if (plan.mode === 'restore_history') {
            await conn.query(
                'DELETE FROM aluno_graduacoes WHERE id = ? AND aluno_id = ?',
                [plan.deleteGradId, alunoId]
            );
            await conn.query(
                'UPDATE aluno_graduacoes SET atual = 1 WHERE id = ? AND aluno_id = ?',
                [plan.restoreGradId, alunoId]
            );
        } else {
            const obsRetrocesso = rawMotivo
                ? `Retrocedido de ${plan.fromLevel.nome}: ${rawMotivo}`
                : `Retrocedido administrativamente de ${plan.fromLevel.nome} para ${plan.toLevel.nome}.`;
            await conn.query(
                'UPDATE aluno_graduacoes SET graduacao_nivel_id = ?, observacoes = ? WHERE id = ? AND aluno_id = ?',
                [plan.targetLevelId, obsRetrocesso, plan.updateGradId, alunoId]
            );
        }

        // Remove apenas ficha de avaliação vazia criada automaticamente pela promoção indevida;
        // mantém intacta a avaliação salva anteriormente na faixa restaurada.
        await conn.query(`
            DELETE FROM aluno_avaliacoes_graduacao
            WHERE aluno_id = ? AND modalidade_id = ? AND graduacao_nivel_id = ?
              AND total_pontos_obtidos = 0
              AND (observacoes_professor IS NULL OR TRIM(observacoes_professor) = '')
        `, [alunoId, modalidadeId, plan.fromLevel.id]);

        await conn.commit();

        res.json({
            success: true,
            message: `Graduação retrocedida de "${plan.fromLevel.nome}" para "${plan.toLevel.nome}" com sucesso!`,
            data: {
                modo: plan.mode,
                faixa_removida: plan.fromLevel,
                faixa_restaurada: plan.toLevel
            }
        });
    } catch (err) {
        await conn.rollback().catch(() => { });
        console.error('Erro ao retroceder graduação:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao retroceder graduação.' });
    } finally {
        conn.release();
    }
});

// POST /api/alunos/:id/resetar-senha - Redefinição administrativa de senha do aluno
router.post('/:id/resetar-senha', authenticateToken, authorizeRoles('admin', 'professor'), async (req, res) => {
    try {
        const alunoId = parseInt(req.params.id, 10);
        if (isNaN(alunoId) || alunoId <= 0) {
            return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
        }

        const [alunos] = await pool.query('SELECT id, nome_completo, email FROM alunos WHERE id = ? AND deleted_at IS NULL', [alunoId]);
        if (alunos.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }
        const aluno = alunos[0];

        let { nova_senha } = req.body;
        if (nova_senha && typeof nova_senha === 'string') {
            nova_senha = nova_senha.trim();
        }

        // Se nenhuma senha foi fornecida, gera uma senha temporária criptograficamente aleatória
        if (!nova_senha) {
            const randomCode = crypto.randomInt(1000, 10000);
            nova_senha = `Kz@${randomCode}`;
        } else if (nova_senha.length < 6) {
            return res.status(400).json({ success: false, error: 'A nova senha deve possuir no mínimo 6 caracteres.' });
        }

        const senhaHash = await bcrypt.hash(nova_senha, 10);
        const alunoEmail = (aluno.email || `aluno${alunoId}@procombate.local`).trim().toLowerCase();

        // Atualiza a senha no registro do aluno
        await pool.query('UPDATE alunos SET senha_app_hash = ? WHERE id = ?', [senhaHash, alunoId]);

        // Sincroniza ou cria a conta de login na tabela relacional usuarios_alunos
        await pool.query(`
            INSERT INTO usuarios_alunos (aluno_id, email, senha_hash, status, email_verificado)
            VALUES (?, ?, ?, 'ativo', 1)
            ON DUPLICATE KEY UPDATE 
                senha_hash = VALUES(senha_hash),
                status = 'ativo',
                email_verificado = 1,
                email = VALUES(email)
        `, [alunoId, alunoEmail, senhaHash]);

        // Revoga sessões ativas anteriores do aluno por segurança
        revokeUserSessions(`aluno:${alunoId}`);
        await pool.query(`
            UPDATE sessoes_usuarios 
            SET revogado = 1 
            WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)
        `, [alunoId]);

        notificationConfigService.dispatchEvent('senha_redefinida_admin', {
            alunoId,
            variables: { email: alunoEmail },
            detalhes: [{ label: 'E-mail de Acesso', value: alunoEmail }]
        });

        res.json({
            success: true,
            message: `Senha do aluno "${aluno.nome_completo}" redefinida com sucesso!`,
            aluno_id: alunoId,
            nome_completo: aluno.nome_completo,
            email: aluno.email,
            nova_senha: nova_senha
        });
    } catch (err) {
        console.error('Erro ao resetar senha do aluno:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao redefinir senha do aluno.' });
    }
});

// Helper compartilhado para exclusão física/definitiva de um aluno e de seus dados relacionais em transação
async function executarExclusaoPermanente(conn, alunoId) {
    const [alunoRows] = await conn.query('SELECT id, nome_completo, foto_perfil_url FROM alunos WHERE id = ?', [alunoId]);
    if (alunoRows.length === 0) {
        return null;
    }
    const aluno = alunoRows[0];

    // 1. Exclusão ordenada de registros dependentes (evita conflitos com foreign keys RESTRICT)
    await conn.query('DELETE FROM faturas WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM matriculas WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM evento_graduacao_convites WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM aluno_avaliacoes_desempenho WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM aluno_avaliacoes_graduacao WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM aluno_conquistas WHERE aluno_id = ?', [alunoId]);
    try {
        await conn.query('DELETE FROM aluno_conquistas_manuais WHERE aluno_id = ?', [alunoId]);
    } catch {
        // tabela pode não ter sido criada ainda
    }
    await conn.query('DELETE FROM aluno_golpes_progresso WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM aluno_graduacoes WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM aluno_historico_medidas WHERE aluno_id = ?', [alunoId]);
    await conn.query('DELETE FROM checkins WHERE aluno_id = ?', [alunoId]);

    // 2. Exclui sessões, redefinições, verificações de e-mail e conta de usuário
    await conn.query('DELETE FROM sessoes_usuarios WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)', [alunoId]);
    await conn.query('DELETE FROM redefinicoes_senha WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)', [alunoId]);
    await conn.query('DELETE FROM verificacoes_email WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)', [alunoId]);
    await conn.query('DELETE FROM usuarios_alunos WHERE aluno_id = ?', [alunoId]);

    // 3. Exclui o registro principal do aluno
    await conn.query('DELETE FROM alunos WHERE id = ?', [alunoId]);

    // 4. Limpa arquivo físico de foto e cópias persistentes se for upload local do sistema
    if (aluno.foto_perfil_url && aluno.foto_perfil_url.startsWith('/uploads/alunos/')) {
        await removeUploadedFile(aluno.foto_perfil_url);
    }

    return aluno;
}

// POST /api/alunos/:id/restaurar - Restaura um cadastro da lixeira de volta para a lista ativa (exclusivo admin)
router.post('/:id/restaurar', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const alunoId = parseInt(req.params.id, 10);
    if (isNaN(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
    }

    try {
        const [alunoRows] = await pool.query('SELECT id, nome_completo, deleted_at FROM alunos WHERE id = ?', [alunoId]);
        if (alunoRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const aluno = alunoRows[0];
        if (!aluno.deleted_at) {
            return res.status(400).json({ success: false, error: 'Este cadastro já está ativo (não está na lixeira).' });
        }

        await pool.query('UPDATE alunos SET deleted_at = NULL, updated_at = NOW() WHERE id = ?', [alunoId]);
        await pool.query('UPDATE usuarios_alunos SET status = "ativo" WHERE aluno_id = ?', [alunoId]).catch(() => { });

        res.json({
            success: true,
            message: `Cadastro de "${aluno.nome_completo}" restaurado com sucesso!`
        });
    } catch (err) {
        console.error('Erro ao restaurar aluno da lixeira:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao restaurar cadastro.' });
    }
});

// DELETE /api/alunos/:id - Soft Delete: Move o cadastro do aluno para a lixeira (exclusivo admin)
router.delete('/:id', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const alunoId = parseInt(req.params.id, 10);
    if (isNaN(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
    }

    try {
        const [alunoRows] = await pool.query('SELECT id, nome_completo, deleted_at FROM alunos WHERE id = ?', [alunoId]);
        if (alunoRows.length === 0) {
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        const aluno = alunoRows[0];
        if (aluno.deleted_at) {
            return res.status(400).json({ success: false, error: 'Este aluno já se encontra na lixeira.' });
        }

        // 1. Marca deleted_at no aluno
        await pool.query('UPDATE alunos SET deleted_at = NOW(), updated_at = NOW() WHERE id = ?', [alunoId]);

        // 2. Desativa acesso de login e encerra sessões ativas
        revokeUserSessions(`aluno:${alunoId}`);
        await pool.query('UPDATE usuarios_alunos SET status = "inativo" WHERE aluno_id = ?', [alunoId]).catch(() => { });
        await pool.query('DELETE FROM sessoes_usuarios WHERE usuario_id IN (SELECT id FROM usuarios_alunos WHERE aluno_id = ?)', [alunoId]).catch(() => { });

        res.json({
            success: true,
            message: `Aluno "${aluno.nome_completo}" movido para a lixeira com sucesso.`
        });
    } catch (err) {
        console.error('Erro ao mover aluno para a lixeira:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao mover aluno para a lixeira.' });
    }
});

// DELETE /api/alunos/:id/permanente - Hard Delete: Exclusão permanente do aluno e de todos os dados vinculados (exclusivo admin)
router.delete('/:id/permanente', authenticateToken, authorizeRoles('admin'), async (req, res) => {
    const alunoId = parseInt(req.params.id, 10);
    if (isNaN(alunoId) || alunoId <= 0) {
        return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const aluno = await executarExclusaoPermanente(conn, alunoId);
        if (!aluno) {
            await conn.rollback();
            return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
        }

        await conn.commit();
        revokeUserSessions(`aluno:${alunoId}`);

        res.json({
            success: true,
            message: `Cadastro de "${aluno.nome_completo}" e todos os registros associados foram excluídos permanentemente.`
        });
    } catch (err) {
        await conn.rollback();
        console.error('Erro ao excluir aluno permanentemente:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao excluir aluno do banco de dados.' });
    } finally {
        conn.release();
    }
});

// POST /api/alunos/avisos/enviar - Envio de avisos avulsos por e-mail (e painel para avisos gerais)
router.post('/avisos/enviar', authenticateToken, authorizeRoles('admin', 'recepcao', 'professor'), async (req, res) => {
    try {
        const rawTitulo = typeof req.body?.titulo === 'string' ? req.body.titulo.trim() : '';
        const rawMensagem = typeof req.body?.mensagem === 'string' ? req.body.mensagem.trim() : '';
        const rawTipo = typeof req.body?.tipo === 'string' ? req.body.tipo.trim().toLowerCase() : 'aviso';
        const rawAlunoId = req.body?.aluno_id;

        if (!rawTitulo || rawTitulo.length > 120) {
            return res.status(400).json({ success: false, error: 'Informe um título válido (até 120 caracteres).' });
        }
        if (!rawMensagem || rawMensagem.length > 4000) {
            return res.status(400).json({ success: false, error: 'Informe uma mensagem válida (até 4000 caracteres).' });
        }

        const tiposPermitidos = ['aviso', 'campanha', 'urgente'];
        const tipoAviso = tiposPermitidos.includes(rawTipo) ? rawTipo : 'aviso';
        const badgeLabel = tipoAviso === 'urgente' ? 'AVISO IMPORTANTE' : tipoAviso === 'campanha' ? 'CAMPANHA / EVENTO' : 'AVISO DA ACADEMIA';

        let recipients = [];
        let isGeral = true;

        if (rawAlunoId !== undefined && rawAlunoId !== null && String(rawAlunoId).trim() !== '') {
            const alunoId = parseInt(rawAlunoId, 10);
            if (isNaN(alunoId) || alunoId <= 0) {
                return res.status(400).json({ success: false, error: 'ID de aluno inválido.' });
            }
            isGeral = false;
            const [rows] = await pool.query(
                "SELECT id, nome_completo, email FROM alunos WHERE id = ? AND deleted_at IS NULL",
                [alunoId]
            );
            if (rows.length === 0) {
                return res.status(404).json({ success: false, error: 'Aluno não encontrado.' });
            }
            if (!rows[0].email || !rows[0].email.includes('@')) {
                return res.status(400).json({ success: false, error: 'Este aluno não possui um e-mail válido cadastrado.' });
            }
            recipients = rows;
        } else {
            const [rows] = await pool.query(
                "SELECT id, nome_completo, email FROM alunos WHERE status = 'ativo' AND deleted_at IS NULL AND email IS NOT NULL AND email != ''"
            );
            recipients = rows;
        }

        // Registra na caixa de avisos do portal quando for comunicado geral
        if (isGeral) {
            try {
                await pool.query(
                    `INSERT INTO avisos_campanhas (titulo, tipo, descricao, tag_destaque, ativo)
                     VALUES (?, ?, ?, ?, 1)`,
                    [rawTitulo, tipoAviso === 'campanha' ? 'campanha' : 'aviso', rawMensagem, badgeLabel]
                );
            } catch (avisoErr) {
                console.warn('[Alunos] Falha ao registrar aviso em avisos_campanhas:', avisoErr.message);
            }
        }

        const result = await emailService.sendBulkNotificationEmails(recipients, {
            badgeText: badgeLabel,
            titulo: rawTitulo,
            assunto: `${rawTitulo} — PRO COMBATE`,
            mensagem: rawMensagem,
            ctaLabel: 'Acessar Portal do Aluno'
        });

        res.json({
            success: true,
            message: result.enviados > 0
                ? `Aviso enviado com sucesso para ${result.enviados} aluno(s)!`
                : 'Aviso registrado, porém nenhum aluno elegível possuía e-mail válido.',
            data: result
        });
    } catch (err) {
        console.error('Erro ao enviar aviso avulso por e-mail:', err);
        res.status(500).json({ success: false, error: 'Erro interno ao enviar aviso por e-mail.' });
    }
});

module.exports = router;
