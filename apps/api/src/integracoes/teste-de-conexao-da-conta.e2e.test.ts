import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { LimitePorOrigem } from '../autenticacao/limite-por-origem'
import { BancoService } from '../banco/banco.service'
import { type ClinicaId, clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from './cofre-de-integracoes'
import { ErroDoMedx } from './medx/erros'
import { LeitorDoMedx } from './medx/leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX as MSG } from './medx/mensagens-da-conta'
import type { Transporte } from './medx/transporte'
import { type LimitesDoTeste, TesteDeConexao } from './teste-de-conexao'

/**
 * O TESTE DE CONEXÃO E A CONTA DO MEDX (spec `medx-o-que-e-desta-clinica` R1,
 * R2, R4, R9, R11.4; gate SG-1, SG-4, SG-5, SG-9, SG-10, SG R-1, LG-4; ticket T2).
 *
 * Seams: "repositórios sobre Postgres real" (papéis reais, gatilhos e RLS da
 * 0116/0117) e o `LeitorDoMedx` com o MedX FALSO — um transporte que responde
 * por token, como contas diferentes do MedX responderiam.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'
const URL_APP = 'postgresql://fir_app:fir_local_dev@127.0.0.1:4832/fir'
const URL_INT = 'postgresql://fir_integracoes:fir_local_dev@127.0.0.1:4832/fir'

const sufixo = randomBytes(4).toString('hex')
const selo = SeloDeIntegracoes.doAmbiente()
const abertura = AberturaDeIntegracoes.doAmbiente()
const impressoes = ImpressoesDeIntegracoes.doAmbiente()
let m: pg.Client
let banco: BancoService
let operador: string
const clinicas: string[] = []
const grupos: string[] = []
const tokens: string[] = []
const unidadesVistas: { id: string; documento: string | null }[] = []
/** Tudo o que nunca pode aparecer em banco, log ou resposta: documento, CNES, endereço, CEP, telefone. */
const proibidos: string[] = []

// --- o MedX falso: cada token é um usuário de uma conta ----------------------
type ContaFalsa = { usuario: number; unidades: Record<string, unknown>[]; setores: Record<string, unknown>[]; falha?: ErroDoMedx }
const porToken = new Map<string, ContaFalsa>()
const ESCOPOS = 'agenda:read contatos:details:read financas:read'
const transporte: Transporte = async (p) => {
  const token = p.caminho === '/token' ? String((p.corpo as { integrationToken: string }).integrationToken) : String(p.bearer).slice(4)
  const conta = porToken.get(token)
  if (conta === undefined) throw new ErroDoMedx('recusada')
  if (conta.falha) throw conta.falha
  if (p.caminho === '/token') return JSON.stringify({ accessToken: `jwt-${token}`, expiresInSeconds: 900, scope: ESCOPOS })
  if (p.caminho === '/agenda/usuario-atual') return JSON.stringify({ id: conta.usuario, nome: 'Integração FIR' })
  if (p.caminho === '/financas/unidades') return JSON.stringify({ unidades: conta.unidades, page: { hasMore: false } })
  if (p.caminho === '/agenda/setores') return JSON.stringify({ items: conta.setores, page: { limit: 100, hasMore: false, nextCursor: null, total: null }, meta: { requestId: 'falso', generatedAt: '2026-01-01T00:00:00-03:00' } })
  if (p.caminho === '/agenda/catalogos') return JSON.stringify({ status: [{ id: 0, nome: 'Agendado' }] })
  throw new Error(`rota inesperada ${p.caminho}`)
}

// Teto abaixo de 9.000.000: o CNES falso é `9.000.000 + id % 999.999`, e um id de
// setor nessa faixa coincidia com o CNES de uma unidade e reprovava a busca por proibidos.
let idSeguinte = 3_000_000 + randomBytes(2).readUInt16BE(0) * 80
const novoId = () => ++idSeguinte
const documento = () => {
  const d = String(randomBytes(6).readUIntBE(0, 6)).padStart(14, '0')
  proibidos.push(d)
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`
}
function unidade(nome = 'Clínica Norte', doc: string | null = documento()): Record<string, unknown> {
  const id = novoId()
  unidadesVistas.push({ id: String(id), documento: doc })
  const cnes = String(9_000_000 + (id % 999_999))
  proibidos.push(cnes, `Rua Secreta ${id}`, `489${id}`.slice(0, 8), `9${id}`.slice(0, 9))
  return {
    id,
    nome,
    municipio: 'Juazeiro',
    uf: 'BA',
    razaoSocial: `${nome} Ltda`,
    documento: doc,
    cnes,
    endereco: `Rua Secreta ${id}`,
    cep: `489${id}`.slice(0, 8),
    smsDdd: '74',
    smsTelefone: `9${id}`.slice(0, 9),
  }
}
const setor = (nome = 'Clínica Norte') => ({ id: novoId(), nome, smsDdd: '74', smsTelefone: '988887777' })
function token(conta: ContaFalsa): string {
  const t = `medx_${randomBytes(18).toString('hex')}`
  porToken.set(t, conta)
  tokens.push(t)
  return t
}
const contaFalsa = (n = 1): ContaFalsa => ({
  usuario: novoId(),
  unidades: Array.from({ length: n }, (_, i) => unidade(`Clínica ${i}`)),
  setores: Array.from({ length: n }, (_, i) => setor(`Clínica ${i}`)),
})
const outroUsuario = (c: ContaFalsa): ContaFalsa => ({ usuario: novoId(), unidades: c.unidades, setores: c.setores })

// --- o banco ------------------------------------------------------------------
const comoOperador = () => m.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])

async function novaClinica(): Promise<ClinicaId> {
  await declararAtorSistema(m)
  const id = (
    await m.query<{ id: string }>('INSERT INTO clinicas (codigo, nome) VALUES ($1, $2) RETURNING id', [
      `tc-${sufixo}-${clinicas.length}`,
      `Clínica do teste ${sufixo} ${clinicas.length}`,
    ])
  ).rows[0]!.id
  clinicas.push(id)
  return clinicaIdDeFonteConfiavel(id)
}
async function novoGrupo(): Promise<string> {
  const id = (await m.query<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo T2 ${sufixo}`])).rows[0]!.id
  grupos.push(id)
  return id
}
async function entrar(clinica: string, grupo: string): Promise<void> {
  await comoOperador()
  await m.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [clinica, grupo, operador])
  await declararAtorSistema(m)
}
const nomeDa = async (clinica: string) => (await m.query<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [clinica])).rows[0]!.nome

/** O que o painel grava ao colar a chave: o termo, o selo, a impressão; sem conta. */
async function gravarChave(clinica: string, chave: string): Promise<void> {
  const s = selo.selar(clinica, 'medx', chave)
  await m.query(
    `INSERT INTO integracoes_da_clinica
       (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave, verificacao,
        verificacao_pedida_em, termo_assinado_em, termo_assinado_por, termo_versao)
     VALUES ($1, 'medx', $2, $3, $4, $5, 'nao_verificada', now(), '2026-11-16', 'Dra. X', 'v1')
     ON CONFLICT (clinica_id) DO UPDATE SET segredo_cifrado = $2, segredo_versao = $3, final_da_chave = $4,
       impressao_da_chave = $5, verificacao = 'nao_verificada', usuario_externo_id = NULL, agenda_ligada = false,
       faturamento_ligado = false, conta_do_medx_id = NULL, unidade_externa_id = NULL, unidade_nome = NULL,
       unidade_cidade = NULL, impressao_da_unidade = NULL, setor_id = NULL, setor_nome = NULL`,
    [clinica, s.cifrado, s.versao, chave.slice(-4), selo.impressao('medx', chave)],
  )
}

type Linha = {
  verificacao: string
  conta_do_medx_id: string | null
  ultimo_erro: string
  escolha_id: string | null
  unidade_externa_id: string | null
  impressao_da_unidade: string | null
  setor_id: string | null
  impressao_da_chave: string | null
  usuario_externo_id: string | null
  agenda_ligada: boolean
  segredo_cifrado: Buffer | null
  segredo_versao: number | null
}
const linha = async (clinica: string): Promise<Linha> =>
  (
    await m.query<Linha>(
      `SELECT verificacao, conta_do_medx_id, ultimo_erro, escolha_id, unidade_externa_id::text AS unidade_externa_id,
              impressao_da_unidade, setor_id::text AS setor_id, impressao_da_chave, usuario_externo_id, agenda_ligada,
              segredo_cifrado, segredo_versao
         FROM integracoes_da_clinica WHERE clinica_id = $1`,
      [clinica],
    )
  ).rows[0]!
const chaveAberta = async (clinica: string) => {
  const l = await linha(clinica)
  return abertura.abrir(clinica, 'medx', l.segredo_cifrado!, l.segredo_versao!)
}
const instantaneo = async (clinica: string) =>
  (
    await m.query<{ tipo: string; externo_id: string; impressao_da_unidade: string | null; impressao_da_chave: string; texto: string }>(
      `SELECT tipo, externo_id::text AS externo_id, impressao_da_unidade, impressao_da_chave, row_to_json(t)::text AS texto
         FROM catalogo_do_teste t WHERE clinica_id = $1 ORDER BY tipo, externo_id`,
      [clinica],
    )
  ).rows

/** O que o T3 gravará: a autorização do titular para a conta ATUAL da integração. */
const autorizar = (clinica: string) =>
  m.query(
    `UPDATE integracoes_da_clinica SET autorizacao_titular_nome = 'Titular', autorizacao_assinada_por = 'Titular',
            autorizacao_em = '2026-11-24', autorizacao_versao = 'v2', autorizacao_conta_do_medx_id = conta_do_medx_id
      WHERE clinica_id = $1`,
    [clinica],
  )
/** O que o T3 gravará: a escolha COPIADA do instantâneo. */
const escolherDoInstantaneo = (clinica: string) =>
  m.query(
    `UPDATE integracoes_da_clinica i SET unidade_externa_id = u.externo_id, unidade_nome = u.nome,
            impressao_da_unidade = u.impressao_da_unidade, setor_id = s.externo_id, setor_nome = s.nome
       FROM (SELECT * FROM catalogo_do_teste WHERE clinica_id = $1 AND tipo = 'unidade' ORDER BY externo_id LIMIT 1) u,
            (SELECT * FROM catalogo_do_teste WHERE clinica_id = $1 AND tipo = 'setor' ORDER BY externo_id LIMIT 1) s
      WHERE i.clinica_id = $1`,
    [clinica],
  )
async function admissivel(clinica: string): Promise<{ admissivel: boolean; motivo: string | null }> {
  const c = new pg.Client({ connectionString: URL_INT })
  await c.connect()
  try {
    await c.query('BEGIN')
    await c.query(`SELECT set_config('app.clinica_id', $1, true)`, [clinica])
    const r = await c.query<{ admissivel: boolean; motivo: string | null }>('SELECT admissivel, motivo FROM conta_do_medx_admissivel()')
    await c.query('COMMIT')
    return r.rows[0]!
  } finally {
    await c.end()
  }
}

const generosos = (): LimitesDoTeste => ({ curto: new LimitePorOrigem(1000, 60_000), longo: new LimitePorOrigem(1000, 3_600_000) })
const leitor = new LeitorDoMedx(transporte)
const teste = (limites: LimitesDoTeste = generosos()) => new TesteDeConexao(banco, abertura, leitor, impressoes, limites)

const saida: string[] = []
beforeAll(async () => {
  for (const nivel of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, nivel).mockImplementation((...a: unknown[]) => {
      saida.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
    })
  }
  m = new pg.Client({ connectionString: URL_MIG })
  await m.connect()
  await declararAtorSistema(m)
  operador = (
    await m.query<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', 'x') RETURNING id`, [
      `medx.t2.${sufixo}`,
    ])
  ).rows[0]!.id
  banco = new BancoService()
})

afterAll(async () => {
  vi.restoreAllMocks()
  await declararAtorSistema(m)
  const contas = await m.query<{ id: string }>(
    `SELECT conta_do_medx_id AS id FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = ANY($1)
     UNION SELECT id FROM contas_do_medx WHERE impressao_da_chave_vigente = ANY($2)`,
    [unidadesVistas.map((u) => impressoes.daUnidade('medx', u.id, u.documento, '0')), tokens.map((t) => selo.impressao('medx', t))],
  )
  for (const id of clinicas) await apagarClinicaDeTeste(m, id)
  for (const g of grupos) await m.query('DELETE FROM grupos WHERE id = $1', [g])
  await m.query('DELETE FROM contas_do_medx WHERE id = ANY($1::uuid[])', [contas.rows.map((r) => r.id)])
  await apagarOperadorDeTeste(m, operador)
  await m.end()
  await banco.onModuleDestroy()
})

describe('a conta do MedX no teste de conexão (R1, R2)', () => {
  it('mesma conta com OUTRO token, no mesmo grupo: recusa "outra chave"; com a mesma chave, entra na mesma conta', async () => {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const conta = contaFalsa()
    const k1 = token(conta)
    await gravarChave(a, k1)
    expect(await teste().executar(a)).toBe('ok')
    const x = (await linha(a)).conta_do_medx_id
    expect(x).not.toBeNull()

    await gravarChave(b, token(outroUsuario(conta)))
    expect(await teste().executar(b)).toBe('recusada')
    expect(await linha(b)).toMatchObject({ verificacao: 'recusada', conta_do_medx_id: null, ultimo_erro: MSG.outra_chave })
    expect(await instantaneo(b)).toEqual([])

    await gravarChave(b, k1)
    expect(await teste().executar(b)).toBe('ok')
    expect(await linha(b)).toMatchObject({ verificacao: 'ok', conta_do_medx_id: x, ultimo_erro: '' })
    expect(await admissivel(b)).toEqual({ admissivel: true, motivo: null })
  })

  it('outro grupo, ou sem grupo: a recusa é UMA frase, sem nome de clínica, com o mesmo token ou com outro (SG-4)', async () => {
    const [g1, g2] = [await novoGrupo(), await novoGrupo()]
    const [a, c, semGrupo] = [await novaClinica(), await novaClinica(), await novaClinica()]
    await entrar(a, g1)
    await entrar(c, g2)
    const conta = contaFalsa()
    const k1 = token(conta)
    await gravarChave(a, k1)
    expect(await teste().executar(a)).toBe('ok')
    const nomeA = await nomeDa(a)
    for (const [clinica, chave] of [
      [c, k1],
      [c, token(outroUsuario(conta))],
      [semGrupo, k1],
    ] as const) {
      await gravarChave(clinica, chave)
      expect(await teste().executar(clinica)).toBe('recusada')
      const l = await linha(clinica)
      expect(l).toMatchObject({ verificacao: 'recusada', conta_do_medx_id: null, ultimo_erro: MSG.nao_pode_usar })
      expect(l.ultimo_erro).not.toContain(nomeA)
    }
    expect(saida.join('\n')).not.toContain(nomeA)
  })

  it('dois testes AO MESMO TEMPO, da mesma conta nova, em clínicas de grupos diferentes: uma conta e uma recusa (SG-9)', async () => {
    const [g1, g2] = [await novoGrupo(), await novoGrupo()]
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g1)
    await entrar(b, g2)
    const k = token(contaFalsa(2))
    await gravarChave(a, k)
    await gravarChave(b, k)
    const r = await Promise.all([teste().executar(a), teste().executar(b)])
    expect([...r].sort()).toEqual(['ok', 'recusada'])
    const contas = [(await linha(a)).conta_do_medx_id, (await linha(b)).conta_do_medx_id].filter((x) => x !== null)
    expect(contas).toHaveLength(1)
    const nas = await m.query<{ n: number }>(
      'SELECT count(DISTINCT conta_do_medx_id)::int AS n FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = ANY($1)',
      [unidadesVistas.slice(-2).map((u) => impressoes.daUnidade('medx', u.id, u.documento, '0'))],
    )
    expect(nas.rows[0]!.n).toBe(1)
  })

  it('a "Geral" (id 1, sem documento) de duas contas diferentes não junta as contas: cada clínica fica na sua', async () => {
    // O caso de 03/12/2026: a Clínica Rage caía na conta do Dr. Tadeu, "já está ligada com outra chave".
    const geral = (): Record<string, unknown> => ({ id: 1, nome: 'Geral', documento: null })
    const g = await novoGrupo()
    const [tadeu, rage] = [await novaClinica(), await novaClinica()]
    await entrar(tadeu, g)
    await entrar(rage, g)
    await gravarChave(tadeu, token({ usuario: novoId(), unidades: [geral(), unidade('Juazeiro')], setores: [setor('Clínica')] }))
    expect(await teste().executar(tadeu)).toBe('ok')
    await gravarChave(rage, token({ usuario: novoId(), unidades: [geral()], setores: [setor('Clínica')] }))
    expect(await teste().executar(rage)).toBe('ok')
    const [x, y] = [await linha(tadeu), await linha(rage)]
    expect(y).toMatchObject({ verificacao: 'ok', ultimo_erro: '' })
    expect(y.conta_do_medx_id).not.toBeNull()
    expect(y.conta_do_medx_id).not.toBe(x.conta_do_medx_id)
    // E a mesma chave na conta continua dando a mesma conta.
    expect(await teste().executar(rage)).toBe('ok')
    expect((await linha(rage)).conta_do_medx_id).toBe(y.conta_do_medx_id)
  })

  it('a escolha da "Geral" gravada com a impressão antiga sobrevive ao teste, com o mesmo escolha_id', async () => {
    const a = await novaClinica()
    await gravarChave(a, token({ usuario: novoId(), unidades: [{ id: 1, nome: 'Geral', documento: null }, unidade('Fortaleza')], setores: [setor('Clínica')] }))
    expect(await teste().executar(a)).toBe('ok')
    await autorizar(a)
    // Como o Dr. Tadeu está em produção: a "Geral" escolhida antes da ADR, com `id | -`.
    await m.query(
      `UPDATE integracoes_da_clinica i SET unidade_externa_id = 1, unidade_nome = 'Geral', impressao_da_unidade = $2,
              setor_id = s.externo_id, setor_nome = s.nome, agenda_ligada = true
         FROM (SELECT * FROM catalogo_do_teste WHERE clinica_id = $1 AND tipo = 'setor' LIMIT 1) s
        WHERE i.clinica_id = $1`,
      [a, impressoes.daUnidadeSemDocumentoAntiga('medx', '1')],
    )
    const escolha = (await linha(a)).escolha_id
    expect(escolha).not.toBeNull()
    expect(await teste().executar(a)).toBe('ok')
    expect(await linha(a)).toMatchObject({ escolha_id: escolha, unidade_externa_id: '1', agenda_ligada: true, ultimo_erro: '' })
  })

  it('impressões de duas contas: "Conta do MedX ambígua", recusada, e nada se funde', async () => {
    const [a, b, d] = [await novaClinica(), await novaClinica(), await novaClinica()]
    const [cx, cy] = [contaFalsa(), contaFalsa()]
    await gravarChave(a, token(cx))
    await gravarChave(b, token(cy))
    expect(await teste().executar(a)).toBe('ok')
    expect(await teste().executar(b)).toBe('ok')
    const [x, y] = [(await linha(a)).conta_do_medx_id, (await linha(b)).conta_do_medx_id]
    expect(x).not.toBe(y)
    await gravarChave(d, token({ usuario: novoId(), unidades: [...cx.unidades, ...cy.unidades], setores: cx.setores }))
    expect(await teste().executar(d)).toBe('recusada')
    expect(await linha(d)).toMatchObject({ verificacao: 'recusada', conta_do_medx_id: null, ultimo_erro: MSG.ambigua })
    const donos = await m.query<{ conta_do_medx_id: string }>(
      'SELECT DISTINCT conta_do_medx_id FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = ANY($1::uuid[])',
      [[x, y]],
    )
    expect(donos.rows).toHaveLength(2)
    expect(saida.some((s) => s.includes('ALERTA') && s.includes(d) && s.includes('ambígua'))).toBe(true)
  })
})

describe('a escolha e o documento da unidade (R1, R4)', () => {
  it('documento mudou no MedX: a conta é a mesma, a impressão nova entra nela, a escolha sai e a integração pausa', async () => {
    const a = await novaClinica()
    const conta = contaFalsa()
    const k = token(conta)
    await gravarChave(a, k)
    expect(await teste().executar(a)).toBe('ok')
    const x = (await linha(a)).conta_do_medx_id
    await autorizar(a)
    await escolherDoInstantaneo(a)
    await m.query('UPDATE integracoes_da_clinica SET agenda_ligada = true WHERE clinica_id = $1', [a])
    const escolha = (await linha(a)).escolha_id
    expect(escolha).not.toBeNull()

    // O mesmo documento: a escolha sobrevive, com o mesmo escolha_id, e a agenda segue ligada.
    expect(await teste().executar(a)).toBe('ok')
    expect(await linha(a)).toMatchObject({ escolha_id: escolha, agenda_ligada: true, ultimo_erro: '' })

    const u = conta.unidades[0]!
    u['documento'] = documento()
    unidadesVistas.push({ id: String(u['id']), documento: String(u['documento']) })
    expect(await teste().executar(a)).toBe('ok')
    expect(await linha(a)).toMatchObject({
      verificacao: 'ok',
      conta_do_medx_id: x,
      escolha_id: null,
      unidade_externa_id: null,
      setor_id: null,
      agenda_ligada: false,
      ultimo_erro: MSG.confira_a_escolha,
    })
    const imps = await m.query<{ n: number }>('SELECT count(*)::int AS n FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = $1', [x])
    expect(imps.rows[0]!.n).toBe(2)
    // A escolha que o teste não viu espera o Operador: nada de escolha automática por cima.
    expect(await instantaneo(a)).toHaveLength(2)
    const t = await m.query<{ motivo: string }>(
      `SELECT motivo FROM auditoria WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' AND motivo IS NOT NULL ORDER BY id DESC LIMIT 1`,
      [a],
    )
    expect(t.rows[0]!.motivo).toMatch(/confira qual clínica do MedX é esta/)
  })
})

describe('o instantâneo do catálogo (R9, SG-5, LG-4)', () => {
  it('só a lista branca, com a impressão da chave e das unidades; nunca documento, CNES, endereço, CEP ou telefone', async () => {
    const a = await novaClinica()
    const conta = contaFalsa(2)
    const k = token(conta)
    await gravarChave(a, k)
    const r = await teste().executar(a)
    expect(r).toBe('ok')
    const linhas = await instantaneo(a)
    expect(linhas.map((l) => l.tipo)).toEqual(['setor', 'setor', 'unidade', 'unidade'])
    for (const l of linhas) {
      expect(l.impressao_da_chave).toBe(selo.impressao('medx', k))
      for (const p of proibidos) expect(l.texto).not.toContain(p)
      expect(l.texto).not.toMatch(/cnes|cep|endereco|sms|documento/i)
    }
    const doCatalogo = linhas.filter((l) => l.tipo === 'unidade').map((l) => l.impressao_da_unidade)
    expect(new Set(doCatalogo)).toEqual(
      new Set(conta.unidades.map((u) => impressoes.daUnidade('medx', String(u['id']), String(u['documento']), '0'))),
    )
    // Nada de documento na integração nem na trilha, e a sessão da clínica não lê o instantâneo.
    const tudo = await m.query<{ t: string }>(
      `SELECT coalesce((SELECT row_to_json(i)::text FROM integracoes_da_clinica i WHERE clinica_id = $1), '') ||
              coalesce((SELECT string_agg(coalesce(de::text, '') || coalesce(para::text, ''), ' ') FROM auditoria WHERE clinica_id = $1), '') AS t`,
      [a],
    )
    for (const p of proibidos) expect(tudo.rows[0]!.t).not.toContain(p)
    const app = new pg.Client({ connectionString: URL_APP })
    await app.connect()
    try {
      await expect(app.query('SELECT 1 FROM catalogo_do_teste')).rejects.toMatchObject({ code: '42501' })
    } finally {
      await app.end()
    }

    // O teste seguinte substitui; o recusado apaga.
    conta.unidades.pop()
    expect(await teste().executar(a)).toBe('ok')
    expect((await instantaneo(a)).filter((l) => l.tipo === 'unidade')).toHaveLength(1)
    conta.falha = new ErroDoMedx('indisponivel')
    expect(await teste().executar(a)).toBe('recusada')
    expect(await instantaneo(a)).toEqual([])
  })

  it('o teste apaga, logo no início, o instantâneo de mais de 24 h — mesmo sem chave', async () => {
    const a = await novaClinica()
    const imp = randomBytes(32).toString('hex')
    await m.query(
      `INSERT INTO catalogo_do_teste (clinica_id, provedor, tipo, externo_id, nome, impressao_da_chave, testado_em)
       VALUES ($1, 'medx', 'setor', 1, 'Velho', $2, now() - interval '25 hours'), ($1, 'medx', 'setor', 2, 'Novo', $2, now())`,
      [a, imp],
    )
    expect(await teste().executar(a)).toBe('sem-chave')
    expect((await instantaneo(a)).map((l) => l.externo_id)).toEqual(['2'])
  })
})

describe('a escolha automática (R11.4)', () => {
  it('uma unidade, um setor, conta só desta clínica e autorização desta conta: escolhe, com trilha "automática"', async () => {
    const a = await novaClinica()
    const conta = contaFalsa(1)
    await gravarChave(a, token(conta))
    expect(await teste().executar(a)).toBe('ok')
    // Sem a autorização do titular desta conta, não escolhe.
    expect((await linha(a)).escolha_id).toBeNull()
    await autorizar(a)
    expect(await teste().executar(a)).toBe('ok')
    const l = await linha(a)
    const u = conta.unidades[0]!
    expect(l).toMatchObject({
      unidade_externa_id: String(u['id']),
      setor_id: String(conta.setores[0]!['id']),
      impressao_da_unidade: impressoes.daUnidade('medx', String(u['id']), String(u['documento']), '0'),
      agenda_ligada: false,
    })
    expect(l.escolha_id).not.toBeNull()
    // Gravada a escolha, o instantâneo sai.
    expect(await instantaneo(a)).toEqual([])
    const t = await m.query<{ motivo: string }>(
      `SELECT motivo FROM auditoria WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' ORDER BY id DESC LIMIT 1`,
      [a],
    )
    expect(t.rows[0]!.motivo).toMatch(/^Escolha automática/)
  })

  it('duas unidades, ou a conta em outra clínica do grupo: não escolhe sozinho', async () => {
    const a = await novaClinica()
    await gravarChave(a, token(contaFalsa(2)))
    expect(await teste().executar(a)).toBe('ok')
    await autorizar(a)
    expect(await teste().executar(a)).toBe('ok')
    expect((await linha(a)).escolha_id).toBeNull()

    const g = await novoGrupo()
    const [b, c] = [await novaClinica(), await novaClinica()]
    await entrar(b, g)
    await entrar(c, g)
    const k = token(contaFalsa(1))
    await gravarChave(b, k)
    await gravarChave(c, k)
    expect(await teste().executar(b)).toBe('ok')
    expect(await teste().executar(c)).toBe('ok')
    await autorizar(c)
    expect(await teste().executar(c)).toBe('ok')
    expect((await linha(c)).escolha_id).toBeNull()
  })
})

describe('"Trocar a chave da conta": a chave só se propaga depois do verde na MESMA conta (SG-10)', () => {
  it('recusada ou de outra conta: nada se propaga; verde na mesma conta: cada clínica recebe a chave selada para ela', async () => {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const conta = contaFalsa(2)
    const k1 = token(conta)
    await gravarChave(a, k1)
    await gravarChave(b, k1)
    expect(await teste().executar(a)).toBe('ok')
    expect(await teste().executar(b)).toBe('ok')
    await escolherDoInstantaneo(b)
    const escolhaDeB = (await linha(b)).escolha_id
    const x = (await linha(a)).conta_do_medx_id!

    // O que o T3 fará em A: a vigente da conta vira a chave nova, selada SÓ em A.
    const k2 = token({ ...outroUsuario(conta), falha: new ErroDoMedx('recusada') })
    await m.query('UPDATE contas_do_medx SET impressao_da_chave_vigente = $2 WHERE id = $1', [x, selo.impressao('medx', k2)])
    const s = selo.selar(a, 'medx', k2)
    await m.query(
      `UPDATE integracoes_da_clinica SET segredo_cifrado = $2, segredo_versao = $3, final_da_chave = $4,
              impressao_da_chave = $5, verificacao = 'nao_verificada' WHERE clinica_id = $1`,
      [a, s.cifrado, s.versao, k2.slice(-4), selo.impressao('medx', k2)],
    )
    // B pausa (derivado): a chave dela não é a vigente.
    expect(await admissivel(b)).toEqual({ admissivel: false, motivo: 'outra_chave' })
    // Testar B com a chave antiga não desfaz a pausa: o gatilho nada vê (nem
    // conta nem chave mudaram), e é `conta_do_medx_admissivel()` que recusa.
    expect(await teste().executar(b)).toBe('recusada')
    expect(await linha(b)).toMatchObject({ verificacao: 'recusada', ultimo_erro: MSG.outra_chave, escolha_id: escolhaDeB })

    // 1. O MedX recusou a chave nova: nada muda em B.
    expect(await teste().executar(a)).toBe('recusada')
    expect(await chaveAberta(b)).toBe(k1)

    // 2. A chave nova é de OUTRA conta (unidades que esta conta nunca viu): A
    //    recusada, nada se junta a esta conta, nada se propaga.
    const alheia = contaFalsa(1)
    porToken.set(k2, alheia)
    expect(await teste().executar(a)).toBe('recusada')
    expect(await linha(a)).toMatchObject({ ultimo_erro: MSG.outra_conta, conta_do_medx_id: x })
    expect(await chaveAberta(b)).toBe(k1)
    const daConta = await m.query<{ n: number }>('SELECT count(*)::int AS n FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = $1', [x])
    expect(daConta.rows[0]!.n).toBe(2)
    const u = alheia.unidades[0]!
    const vista = await m.query('SELECT 1 FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = $1', [
      impressoes.daUnidade('medx', String(u['id']), String(u['documento']), '0'),
    ])
    expect(vista.rowCount).toBe(0)

    // 3. Verde na mesma conta: B recebe a chave nova, selada com o AAD de B,
    //    com o resultado do teste, a escolha dela intacta, e a sessão esquecida.
    const usuarioNovo = novoId()
    porToken.set(k2, { ...conta, usuario: usuarioNovo })
    const esquecer = vi.spyOn(leitor, 'esquecer')
    expect(await teste().executar(a)).toBe('ok')
    expect(await chaveAberta(b)).toBe(k2)
    expect(await linha(b)).toMatchObject({
      impressao_da_chave: selo.impressao('medx', k2),
      verificacao: 'ok',
      usuario_externo_id: String(usuarioNovo),
      escolha_id: escolhaDeB,
      ultimo_erro: '',
    })
    expect(await admissivel(b)).toEqual({ admissivel: true, motivo: null })
    expect(esquecer).toHaveBeenCalledWith(b)
    esquecer.mockRestore()
    const t = await m.query<{ motivo: string; texto: string }>(
      `SELECT motivo, coalesce(de::text, '') || coalesce(para::text, '') AS texto FROM auditoria
        WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' ORDER BY id DESC LIMIT 1`,
      [b],
    )
    expect(t.rows[0]!.motivo).toMatch(/propagada/)
    expect(t.rows[0]!.texto).not.toContain(k2)
    expect(t.rows[0]!.texto).not.toContain(selo.impressao('medx', k2))
    // Reentrante: o teste seguinte não sela de novo quem já tem a chave.
    const antes = (await linha(b)).segredo_cifrado!
    expect(await teste().executar(a)).toBe('ok')
    expect((await linha(b)).segredo_cifrado!.equals(antes)).toBe(true)
  })
})

describe('o limite por conta (SG R-1)', () => {
  it('vale para a conta, não para a clínica: duas clínicas da mesma chave dividem o limite, e o MedX não é chamado', async () => {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const k = token(contaFalsa())
    await gravarChave(a, k)
    await gravarChave(b, k)
    const t = teste({ curto: new LimitePorOrigem(2, 60_000), longo: new LimitePorOrigem(100, 3_600_000) })
    expect(await t.executar(a)).toBe('ok')
    expect(await t.executar(b)).toBe('ok')
    const chamadas = vi.spyOn(leitor, 'sessao')
    expect(await t.executar(a)).toBe('limite')
    expect(chamadas).not.toHaveBeenCalled()
    chamadas.mockRestore()
    // Não é veredito sobre a chave: a verificação fica; só o pedido é respondido.
    expect(await linha(a)).toMatchObject({ verificacao: 'ok', ultimo_erro: MSG.limite })
  })
})

describe('o que sai do worker', () => {
  it('nenhum log tem documento, CNES, endereço, CEP ou telefone da unidade', () => {
    expect(saida.length).toBeGreaterThan(0)
    const tudo = saida.join('\n')
    for (const p of proibidos) expect(tudo).not.toContain(p)
  })
})
