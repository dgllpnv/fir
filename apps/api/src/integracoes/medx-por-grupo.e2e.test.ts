import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'

/**
 * O MEDX POR GRUPO NO BANCO (migration 0116; spec `medx-o-que-e-desta-clinica`
 * R1–R4, R7, R8, R10, R11; ticket T1), contra o Postgres REAL e com os papéis
 * reais: gatilho, trava, RLS e GRANT não se mockam.
 *
 * Seam: "repositórios sobre Postgres real" (docs/arquitetura/sistema.md).
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'
const URL_INT = 'postgresql://fir_integracoes:fir_local_dev@127.0.0.1:4832/fir'
const URL_PAINEL = 'postgresql://fir_painel:fir_local_dev@127.0.0.1:4832/fir'
const URL_APP = 'postgresql://fir_app:fir_local_dev@127.0.0.1:4832/fir'
const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), '../../migrations/0116_medx_por_grupo.sql')

const sufixo = randomBytes(4).toString('hex')
const hex = () => randomBytes(32).toString('hex')
let m: pg.Client
let operador: string
const clinicas: string[] = []
const grupos: string[] = []
const contas: string[] = []
let unidadeSeguinte = 7_000_000 + Math.floor(Math.random() * 1_000_000)
const outraUnidade = () => ++unidadeSeguinte

const comoOperador = () => m.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])

async function novaClinica(nome = 'Clínica MedX por grupo'): Promise<string> {
  await declararAtorSistema(m)
  const id = (
    await m.query<{ id: string }>('INSERT INTO clinicas (codigo, nome) VALUES ($1, $2) RETURNING id', [
      `mg-${sufixo}-${clinicas.length}`,
      `${nome} ${clinicas.length}`,
    ])
  ).rows[0]!.id
  clinicas.push(id)
  return id
}

async function novoGrupo(): Promise<string> {
  const id = (await m.query<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo MedX ${sufixo}`]))
    .rows[0]!.id
  grupos.push(id)
  return id
}

async function entrar(clinica: string, grupo: string): Promise<void> {
  await comoOperador()
  await m.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [
    clinica,
    grupo,
    operador,
  ])
  await declararAtorSistema(m)
}

async function sair(clinica: string, grupo: string): Promise<void> {
  await comoOperador()
  await m.query(
    `UPDATE participacao_clinica_grupo SET ate = now(), removido_por = $3
      WHERE clinica_id = $1 AND grupo_id = $2 AND ate IS NULL`,
    [clinica, grupo, operador],
  )
  await declararAtorSistema(m)
}

async function novaConta(): Promise<string> {
  const id = (await m.query<{ id: string }>('INSERT INTO contas_do_medx DEFAULT VALUES RETURNING id')).rows[0]!.id
  contas.push(id)
  return id
}

/** A integração depois de um teste verde (T2), sem conta. */
async function integracao(clinica: string, chave = hex()): Promise<string> {
  await m.query(
    `INSERT INTO integracoes_da_clinica
       (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave,
        termo_assinado_em, termo_assinado_por, termo_versao, verificacao, verificada_em, usuario_externo_id)
     VALUES ($1, 'medx', '\\x00'::bytea, 1, 'abcd', $2, '2026-11-01', 'Dra. X', 'v1', 'ok', now(), 'usuario-1')`,
    [clinica, chave],
  )
  return chave
}

type Escolha = { unidade?: number; impressao?: string; setor?: number; autorizar?: boolean }

/** O que T2/T3 gravam: a conta, a escolha e (por padrão) a autorização do titular desta conta. */
async function escolher(cliente: pg.ClientBase, clinica: string, conta: string, e: Escolha = {}) {
  const unidade = e.unidade ?? outraUnidade()
  const r = await cliente.query<{ escolha_id: string }>(
    `UPDATE integracoes_da_clinica SET
       conta_do_medx_id = $2, unidade_externa_id = $3, unidade_nome = 'Unidade', impressao_da_unidade = $4,
       setor_id = $5, setor_nome = 'Setor',
       autorizacao_titular_nome = CASE WHEN $6 THEN 'Titular' END,
       autorizacao_assinada_por = CASE WHEN $6 THEN 'Titular' END,
       autorizacao_em = CASE WHEN $6 THEN DATE '2026-11-24' END,
       autorizacao_versao = CASE WHEN $6 THEN 'v2' END,
       autorizacao_conta_do_medx_id = CASE WHEN $6 THEN $2::uuid END
     WHERE clinica_id = $1 RETURNING escolha_id`,
    [clinica, conta, unidade, e.impressao ?? hex(), e.setor ?? unidade, e.autorizar ?? true],
  )
  return r.rows[0]!.escolha_id
}

type Linha = {
  conta_do_medx_id: string | null
  escolha_id: string | null
  segredo_cifrado: Buffer | null
  impressao_da_chave: string | null
  verificacao: string
  agenda_ligada: boolean
  faturamento_ligado: boolean
  autorizacao_conta_do_medx_id: string | null
  unidade_externa_id: string | null
  ultimo_erro: string
}
const linha = async (clinica: string): Promise<Linha> =>
  (await m.query<Linha>('SELECT * FROM integracoes_da_clinica WHERE clinica_id = $1', [clinica])).rows[0]!

const ligar = (clinica: string) =>
  m.query('UPDATE integracoes_da_clinica SET agenda_ligada = true, faturamento_ligado = true WHERE clinica_id = $1', [
    clinica,
  ])

/** Uma conexão de papel real, com a clínica e o ator da transação fixados (como o `BancoService`). */
async function conectar(url: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: url })
  c.on('error', () => undefined)
  await c.connect()
  return c
}
async function naClinica(c: pg.ClientBase, clinica: string): Promise<void> {
  await c.query(`SELECT set_config('app.clinica_id', $1, true), set_config('app.pessoa_id', 'sistema', true)`, [clinica])
}
async function emTransacao<T>(url: string, clinica: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = await conectar(url)
  try {
    await c.query('BEGIN')
    await naClinica(c, clinica)
    const r = await fn(c)
    await c.query('COMMIT')
    return r
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined)
    throw e
  } finally {
    await c.end()
  }
}

beforeAll(async () => {
  m = await conectar(URL_MIG)
  await declararAtorSistema(m)
  operador = (
    await m.query<{ id: string }>(
      `INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', 'x') RETURNING id`,
      [`medx.grupo.${sufixo}`],
    )
  ).rows[0]!.id
})

afterAll(async () => {
  await declararAtorSistema(m)
  for (const id of clinicas) await apagarClinicaDeTeste(m, id)
  for (const g of grupos) await m.query('DELETE FROM grupos WHERE id = $1', [g])
  await m.query('DELETE FROM contas_do_medx WHERE id = ANY ($1::uuid[])', [contas])
  await apagarOperadorDeTeste(m, operador)
  await m.end()
})

describe('a conta do MedX (R1)', () => {
  it('dois testes simultâneos da mesma conta nova dão UMA conta; impressões de duas contas não se fundem', async () => {
    const [a, b] = [await novaClinica(), await novaClinica()]
    const impressoes = [hex(), hex(), hex()]
    const ca = await conectar(URL_INT)
    const cb = await conectar(URL_INT)
    try {
      await ca.query('BEGIN')
      await naClinica(ca, a)
      const ra = await ca.query<{ id: string }>('SELECT resolver_conta_do_medx($1) AS id', [impressoes])
      await cb.query('BEGIN')
      await naClinica(cb, b)
      // A segunda espera a trava das impressões da primeira, e então acha a conta dela.
      const pb = cb.query<{ id: string }>('SELECT resolver_conta_do_medx($1) AS id', [[...impressoes].reverse()])
      await new Promise((r) => setTimeout(r, 150))
      await ca.query('COMMIT')
      const rb = await pb
      await cb.query('COMMIT')
      expect(rb.rows[0]!.id).toBe(ra.rows[0]!.id)
      contas.push(ra.rows[0]!.id)
    } finally {
      await ca.end()
      await cb.end()
    }
    const n = await m.query('SELECT count(DISTINCT conta_do_medx_id)::int AS n FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = ANY ($1)', [impressoes])
    expect(n.rows[0].n).toBe(1)

    // Uma impressão de cada conta: "Conta do MedX ambígua" (NULL), e nada se move.
    const outra = await emTransacao(URL_INT, a, async (c) =>
      (await c.query<{ id: string }>('SELECT resolver_conta_do_medx($1) AS id', [[hex()]])).rows[0]!.id,
    )
    contas.push(outra)
    const [i1] = impressoes
    const ambigua = await emTransacao(URL_INT, a, async (c) => {
      const novaImp = (await m.query<{ i: string }>('SELECT impressao_da_unidade AS i FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = $1', [outra])).rows[0]!.i
      return (await c.query<{ id: string | null }>('SELECT resolver_conta_do_medx($1) AS id', [[i1, novaImp]])).rows[0]!.id
    })
    expect(ambigua).toBeNull()
  })

  it('o resolver exige a clínica da transação e impressões válidas; só fir_integracoes o executa', async () => {
    const a = await novaClinica()
    const c = await conectar(URL_INT)
    try {
      await expect(c.query('SELECT resolver_conta_do_medx($1)', [[hex()]])).rejects.toMatchObject({ code: '42501' })
      await c.query('BEGIN')
      await naClinica(c, a)
      await expect(c.query('SELECT resolver_conta_do_medx($1)', [['nao-hex']])).rejects.toMatchObject({ code: '22023' })
      await c.query('ROLLBACK')
    } finally {
      await c.end()
    }
    for (const url of [URL_APP, URL_PAINEL]) {
      const x = await conectar(url)
      try {
        await expect(x.query('SELECT resolver_conta_do_medx($1)', [[hex()]])).rejects.toMatchObject({ code: '42501' })
      } finally {
        await x.end()
      }
    }
  })

  it('nenhum papel da aplicação lê as duas tabelas da conta; fir_app não executa nada da conta nem lê as tabelas novas sem uso', async () => {
    for (const url of [URL_APP, URL_PAINEL, URL_INT]) {
      const x = await conectar(url)
      try {
        for (const t of ['contas_do_medx', 'impressoes_da_conta_do_medx']) {
          await expect(x.query(`SELECT 1 FROM ${t}`)).rejects.toMatchObject({ code: '42501' })
        }
      } finally {
        await x.end()
      }
    }
    const app = await conectar(URL_APP)
    try {
      for (const f of ['conta_do_medx_admissivel()', 'unidades_tomadas_na_conta()', 'clinicas_da_conta()', 'aplicar_retencao_do_medx()']) {
        await expect(app.query(`SELECT * FROM ${f}`)).rejects.toMatchObject({ code: '42501' })
      }
      for (const t of ['catalogo_do_teste', 'escolhas_inativas_do_medx']) {
        await expect(app.query(`SELECT 1 FROM ${t}`)).rejects.toMatchObject({ code: '42501' })
      }
      // Do que é da conta, o balcão lê só a escolha ativa.
      await expect(app.query('SELECT conta_do_medx_id FROM integracoes_da_clinica')).rejects.toMatchObject({ code: '42501' })
      await expect(app.query('SELECT impressao_da_unidade FROM integracoes_da_clinica')).rejects.toMatchObject({ code: '42501' })
    } finally {
      await app.end()
    }
  })
})

describe('onde a conta pode ser usada (R2, R3)', () => {
  it('no mesmo grupo, a segunda clínica entra; fora dele, o UPDATE manual é recusado com a mensagem única', async () => {
    const g = await novoGrupo()
    const [a, b, fora] = [await novaClinica(), await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const chave = hex()
    for (const x of [a, b, fora]) await integracao(x, chave)
    const conta = await novaConta()
    await escolher(m, a, conta)
    await escolher(m, b, conta)
    await expect(escolher(m, fora, conta)).rejects.toMatchObject({
      code: '23514',
      constraint: 'conta_do_medx_fora_do_grupo',
      message: 'esta conta do MedX não pode ser usada nesta clínica',
    })

    // O painel de B vê a conta admissível, com o nome de A; e a unidade de A como tomada, com nome.
    const nomeA = (await m.query<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [a])).rows[0]!.nome
    const adm = await emTransacao(URL_PAINEL, b, async (c) => (await c.query('SELECT * FROM conta_do_medx_admissivel()')).rows[0])
    expect(adm).toEqual({ admissivel: true, motivo: null, clinicas_do_mesmo_grupo: [nomeA] })
    const tomadas = await emTransacao(URL_PAINEL, b, async (c) => (await c.query('SELECT * FROM unidades_tomadas_na_conta()')).rows)
    expect(tomadas).toEqual([{ unidade_externa_id: (await linha(a)).unidade_externa_id, clinica_nome: nomeA }])
    // Fora, sem conta: nada a dizer, e nenhum nome.
    const semConta = await emTransacao(URL_PAINEL, fora, async (c) => (await c.query('SELECT * FROM conta_do_medx_admissivel()')).rows[0])
    expect(semConta).toEqual({ admissivel: false, motivo: 'sem_conta', clinicas_do_mesmo_grupo: [] })
    const daConta = await emTransacao(URL_INT, a, async (c) => (await c.query<{ x: string }>('SELECT x FROM clinicas_da_conta() x')).rows.map((r) => r.x))
    expect(daConta.sort()).toEqual([a, b].sort())
  })

  it('duas clínicas sem grupo comum entrando ao mesmo tempo numa conta nova: uma passa, a outra é recusada', async () => {
    const [a, b] = [await novaClinica(), await novaClinica()]
    const chave = hex()
    await integracao(a, chave)
    await integracao(b, chave)
    const conta = await novaConta()
    const ca = await conectar(URL_MIG)
    const cb = await conectar(URL_MIG)
    try {
      for (const c of [ca, cb]) {
        await c.query('BEGIN')
        await c.query(`SELECT set_config('app.pessoa_id', 'sistema', true)`)
      }
      await escolher(ca, a, conta)
      const pb = escolher(cb, b, conta).then(
        () => 'passou',
        (e: { constraint?: string }) => e.constraint,
      )
      await new Promise((r) => setTimeout(r, 150))
      await ca.query('COMMIT')
      expect(await pb).toBe('conta_do_medx_fora_do_grupo')
      await cb.query('ROLLBACK')
    } finally {
      await ca.end()
      await cb.end()
    }
    expect((await linha(a)).conta_do_medx_id).toBe(conta)
    expect((await linha(b)).conta_do_medx_id).toBeNull()
  })

  it('a conta tem UMA chave: outra chave na mesma conta é recusada enquanto alguém usa a vigente', async () => {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    await integracao(a)
    await integracao(b)
    const conta = await novaConta()
    await escolher(m, a, conta)
    await expect(escolher(m, b, conta)).rejects.toMatchObject({ code: '23514', constraint: 'conta_do_medx_outra_chave' })
  })

  it('gravações concorrentes da mesma unidade na conta: só uma passa', async () => {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const chave = hex()
    await integracao(a, chave)
    await integracao(b, chave)
    const conta = await novaConta()
    const unidade = outraUnidade()
    const ca = await conectar(URL_MIG)
    const cb = await conectar(URL_MIG)
    try {
      for (const c of [ca, cb]) {
        await c.query('BEGIN')
        await c.query(`SELECT set_config('app.pessoa_id', 'sistema', true)`)
      }
      await escolher(ca, a, conta, { unidade, setor: outraUnidade() })
      const pb = escolher(cb, b, conta, { unidade, setor: outraUnidade() }).then(
        () => 'passou',
        (e: { code?: string; constraint?: string }) => `${e.code}:${e.constraint}`,
      )
      await new Promise((r) => setTimeout(r, 150))
      await ca.query('COMMIT')
      expect(await pb).toBe('23505:escolha_unidade_unica_na_conta')
      await cb.query('ROLLBACK')
    } finally {
      await ca.end()
      await cb.end()
    }
    // E a mesma impressão de unidade em OUTRA conta também é recusada (global).
    const outra = await novaClinica()
    await integracao(outra)
    const impressao = (await m.query<{ i: string }>('SELECT impressao_da_unidade AS i FROM integracoes_da_clinica WHERE clinica_id = $1', [a])).rows[0]!.i
    await expect(escolher(m, outra, await novaConta(), { impressao })).rejects.toMatchObject({
      code: '23505',
      constraint: 'escolha_unidade_unica',
    })
  })
})

describe('mudança de grupo (R3): a chave sai na MESMA transação', () => {
  async function doisNoGrupo() {
    const g = await novoGrupo()
    const [a, b] = [await novaClinica(), await novaClinica()]
    await entrar(a, g)
    await entrar(b, g)
    const chave = hex()
    await integracao(a, chave)
    await integracao(b, chave)
    const conta = await novaConta()
    await escolher(m, a, conta)
    await escolher(m, b, conta)
    await ligar(a)
    await ligar(b)
    return { g, a, b, chave, conta }
  }
  const desligada = {
    conta_do_medx_id: null,
    escolha_id: null,
    segredo_cifrado: null,
    impressao_da_chave: null,
    verificacao: 'sem_chave',
    agenda_ligada: false,
    faturamento_ligado: false,
    autorizacao_conta_do_medx_id: null,
    ultimo_erro: 'A clínica saiu do grupo da conta do MedX.',
  }

  it('sair do grupo: a que saiu perde chave, escolha, autorização e posses; a que ficou segue ligada', async () => {
    const { g, a, b } = await doisNoGrupo()
    await m.query(
      `INSERT INTO posse_de_agendamento_externo (clinica_id, provedor, agendamento_hmac, inicio)
       VALUES ($1, 'medx', $2, now() + interval '1 day')`,
      [b, `h:${hex()}`],
    )
    await m.query('BEGIN')
    await sair(b, g)
    // Dentro da mesma transação da saída, já está tudo apagado.
    expect(await linha(b)).toMatchObject(desligada)
    await m.query('COMMIT')
    expect((await m.query('SELECT 1 FROM posse_de_agendamento_externo WHERE clinica_id = $1', [b])).rowCount).toBe(0)
    expect(await linha(a)).toMatchObject({ agenda_ligada: true, faturamento_ligado: true })
    // A trilha é da clínica afetada, com o motivo e o operador que agiu.
    const t = await m.query<{ motivo: string; ator_tipo: string; ator_id: string }>(
      `SELECT motivo, ator_tipo, ator_id::text AS ator_id FROM auditoria
        WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' ORDER BY id DESC LIMIT 1`,
      [b],
    )
    expect(t.rows[0]).toEqual({ motivo: 'A clínica saiu do grupo da conta do MedX', ator_tipo: 'operador', ator_id: operador })
  })

  it('entrar num segundo grupo que conta: sai da conta', async () => {
    const { a, b } = await doisNoGrupo()
    await entrar(b, await novoGrupo())
    expect(await linha(b)).toMatchObject(desligada)
    expect(await linha(a)).toMatchObject({ agenda_ligada: true })
  })

  it('o grupo desativado: as duas saem', async () => {
    const { g, a, b } = await doisNoGrupo()
    await comoOperador()
    await m.query('UPDATE grupos SET ativo = false WHERE id = $1', [g])
    await declararAtorSistema(m)
    expect(await linha(a)).toMatchObject(desligada)
    expect(await linha(b)).toMatchObject(desligada)
  })

  it('voltar ao grupo com a mesma chave não liga com a autorização antiga', async () => {
    const { g, b, chave, conta } = await doisNoGrupo()
    await sair(b, g)
    await entrar(b, g)
    await m.query(
      `UPDATE integracoes_da_clinica SET segredo_cifrado = '\\x00'::bytea, segredo_versao = 1, final_da_chave = 'abcd',
              impressao_da_chave = $2, verificacao = 'ok', usuario_externo_id = 'usuario-1'
        WHERE clinica_id = $1`,
      [b, chave],
    )
    await escolher(m, b, conta, { autorizar: false })
    await expect(ligar(b)).rejects.toMatchObject({ code: '23514', constraint: 'agenda_ligada_exige_setor_e_autorizacao' })
  })
})

describe('a escolha, a autorização e os CHECK (R4, R7)', () => {
  it('ligar sem setor, sem unidade ou sem autorização da conta atual é recusado pelo banco', async () => {
    const a = await novaClinica()
    await integracao(a)
    await expect(ligar(a)).rejects.toMatchObject({ code: '23514' })
    const conta = await novaConta()
    await escolher(m, a, conta, { autorizar: false })
    await expect(
      m.query('UPDATE integracoes_da_clinica SET faturamento_ligado = true WHERE clinica_id = $1', [a]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'faturamento_ligado_exige_unidade_e_autorizacao' })
    // Autorização de OUTRA conta não vale.
    await expect(
      m.query(
        `UPDATE integracoes_da_clinica SET autorizacao_titular_nome = 'T', autorizacao_assinada_por = 'T',
                autorizacao_em = '2026-11-24', autorizacao_versao = 'v2', autorizacao_conta_do_medx_id = $2,
                agenda_ligada = true
          WHERE clinica_id = $1`,
        [a, await novaConta()],
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'agenda_ligada_exige_setor_e_autorizacao' })
  })

  it('mudar de conta apaga a autorização da conta anterior e os vínculos de paciente dela (R7, R8)', async () => {
    const a = await novaClinica()
    await integracao(a)
    const conta = await novaConta()
    await escolher(m, a, conta)
    const p = (await m.query<{ id: string }>('INSERT INTO pacientes (clinica_id, nome) VALUES ($1, $2) RETURNING id', [a, `Pac ${sufixo}`])).rows[0]!.id
    await m.query(`INSERT INTO pacientes_externos (clinica_id, provedor, id_externo_hmac, paciente_id) VALUES ($1, 'medx', $2, $3)`, [a, `h:${hex()}`, p])
    // A supressão (sem paciente) nunca sai.
    await m.query(`INSERT INTO pacientes_externos (clinica_id, provedor, id_externo_hmac, suprimido_em) VALUES ($1, 'medx', $2, now())`, [a, `h:${hex()}`])
    const vinc = await m.query<{ conta_do_medx_id: string }>('SELECT conta_do_medx_id FROM pacientes_externos WHERE clinica_id = $1 AND paciente_id IS NOT NULL', [a])
    expect(vinc.rows[0]!.conta_do_medx_id).toBe(conta)

    await m.query('UPDATE integracoes_da_clinica SET conta_do_medx_id = $2 WHERE clinica_id = $1', [a, await novaConta()])
    const depois = await linha(a)
    expect(depois.autorizacao_conta_do_medx_id).toBeNull()
    const restantes = await m.query<{ paciente_id: string | null }>('SELECT paciente_id FROM pacientes_externos WHERE clinica_id = $1', [a])
    expect(restantes.rows).toEqual([{ paciente_id: null }])
  })

  it('o escolha_id é do banco: novo a cada mudança de unidade ou setor, igual no resto, e ninguém o escreve', async () => {
    const a = await novaClinica()
    await integracao(a)
    const conta = await novaConta()
    const e1 = await escolher(m, a, conta)
    await m.query(`UPDATE integracoes_da_clinica SET escolha_id = gen_random_uuid(), ultimo_erro = 'x' WHERE clinica_id = $1`, [a])
    expect((await linha(a)).escolha_id).toBe(e1)
    const e2 = await escolher(m, a, conta)
    expect(e2).not.toBe(e1)
    const inativas = await m.query<{ escolha_id: string }>('SELECT escolha_id FROM escolhas_inativas_do_medx WHERE clinica_id = $1', [a])
    expect(inativas.rows.map((r) => r.escolha_id)).toEqual([e1])
  })
})

describe('a posse do agendamento (R5)', () => {
  it('invisível para a outra clínica, e ainda assim exclusiva', async () => {
    const [a, b] = [await novaClinica(), await novaClinica()]
    const hmac = `h:${hex()}`
    const tomar = (clinica: string) =>
      emTransacao(URL_APP, clinica, async (c) => {
        const r = await c.query(
          `INSERT INTO posse_de_agendamento_externo (clinica_id, provedor, agendamento_hmac, inicio)
           VALUES ($1, 'medx', $2, now() + interval '2 days') ON CONFLICT DO NOTHING`,
          [clinica, hmac],
        )
        const visiveis = await c.query('SELECT clinica_id FROM posse_de_agendamento_externo WHERE agendamento_hmac = $1', [hmac])
        return { tomou: r.rowCount, visiveis: visiveis.rowCount }
      })
    expect(await tomar(a)).toEqual({ tomou: 1, visiveis: 1 })
    expect(await tomar(b)).toEqual({ tomou: 0, visiveis: 0 })
    // A outra não apaga a posse que não vê.
    await emTransacao(URL_APP, b, async (c) => c.query('DELETE FROM posse_de_agendamento_externo WHERE agendamento_hmac = $1', [hmac]))
    expect((await m.query('SELECT 1 FROM posse_de_agendamento_externo WHERE agendamento_hmac = $1', [hmac])).rowCount).toBe(1)
  })
})

describe('a trilha não leva HMAC nem impressão', () => {
  it('impressão da unidade, HMAC do agendamento e da supressão ficam [oculto]', async () => {
    const a = await novaClinica()
    await integracao(a)
    await escolher(m, a, await novaConta())
    await m.query(
      `INSERT INTO posse_de_agendamento_externo (clinica_id, provedor, agendamento_hmac, inicio) VALUES ($1, 'medx', $2, now())`,
      [a, `h:${hex()}`],
    )
    await m.query(
      `INSERT INTO supressoes_de_agenda_externa (clinica_id, tipo, supressao_hmac) VALUES ($1, 'nome', $2)`,
      [a, `h:${hex()}`],
    )
    const r = await m.query<{ texto: string }>(
      `SELECT coalesce(de::text, '') || coalesce(para::text, '') AS texto FROM auditoria
        WHERE clinica_id = $1 AND entidade IN ('integracoes_da_clinica', 'posse_de_agendamento_externo', 'supressoes_de_agenda_externa')`,
      [a],
    )
    expect(r.rows.length).toBeGreaterThanOrEqual(3)
    for (const { texto } of r.rows) expect(texto).not.toMatch(/[0-9a-f]{64}/)
  })
})

describe('a retenção (R10)', () => {
  it('apaga o vencido, guarda o ativo, e a segunda rodada não apaga nada', async () => {
    const a = await novaClinica()
    await integracao(a)
    const conta = await novaConta()
    const antiga = await escolher(m, a, conta)
    const ativa = await escolher(m, a, conta)
    await m.query(`UPDATE escolhas_inativas_do_medx SET inativa_desde = now() - interval '91 days' WHERE clinica_id = $1`, [a])
    for (const e of [antiga, ativa]) {
      await m.query(
        `INSERT INTO leituras_de_faturamento_externo
           (clinica_id, provedor, dia, faturamento_lido, faturamento_exato, quantidade_de_pagamentos, lido_em, leitura_id, escolha_id)
         VALUES ($1, 'medx', '2026-10-01', 100, 10000, 1, now(), gen_random_uuid(), $2)`,
        [a, e],
      )
    }
    await m.query(
      `INSERT INTO catalogo_do_teste (clinica_id, provedor, tipo, externo_id, nome, impressao_da_chave, testado_em)
       VALUES ($1, 'medx', 'setor', 1, 'Setor', $2, now() - interval '25 hours'),
              ($1, 'medx', 'setor', 2, 'Setor 2', $2, now())`,
      [a, hex()],
    )
    await m.query(
      `INSERT INTO posse_de_agendamento_externo (clinica_id, provedor, agendamento_hmac, inicio)
       VALUES ($1, 'medx', $2, now() - interval '1 hour'), ($1, 'medx', $3, now() + interval '1 day')`,
      [a, `h:${hex()}`, `h:${hex()}`],
    )
    const rodar = () => emTransacao(URL_INT, a, async (c) => (await c.query('SELECT * FROM aplicar_retencao_do_medx()')).rows[0])
    expect(await rodar()).toMatchObject({ catalogo: 1, posses: 1, leituras: 1 })
    expect(await rodar()).toMatchObject({ catalogo: 0, posses: 0, leituras: 0, historicos: 0, vinculos: 0 })
    const ficou = await m.query<{ escolha_id: string }>('SELECT escolha_id FROM leituras_de_faturamento_externo WHERE clinica_id = $1', [a])
    expect(ficou.rows.map((r) => r.escolha_id)).toEqual([ativa])
  })
})

describe('a transição (R11)', () => {
  it('desliga, antes das CHECK, o que estava ligado sem escolha, com o erro do catálogo', async () => {
    const sql = readFileSync(MIGRATION, 'utf8').replace(/\r\n/g, '\n')
    const bloco = sql.slice(sql.indexOf('-- >>> TRANSICAO R11'), sql.indexOf('-- <<< TRANSICAO R11'))
    expect(bloco).toContain('DO $$')
    const a = await novaClinica()
    await integracao(a)
    await m.query('BEGIN')
    try {
      // O estado de antes da 0116: ligada sem conta nem escolha.
      await m.query(`ALTER TABLE integracoes_da_clinica
                       DROP CONSTRAINT agenda_ligada_exige_setor_e_autorizacao,
                       DROP CONSTRAINT faturamento_ligado_exige_unidade_e_autorizacao`)
      await ligar(a)
      await m.query(bloco)
      expect(await linha(a)).toMatchObject({
        agenda_ligada: false,
        faturamento_ligado: false,
        ultimo_erro: 'Escolha qual clínica do MedX é esta.',
      })
      const t = await m.query<{ motivo: string }>(
        `SELECT motivo FROM auditoria WHERE clinica_id = $1 AND entidade = 'integracoes_da_clinica' ORDER BY id DESC LIMIT 1`,
        [a],
      )
      expect(t.rows[0]!.motivo).toBe('Escolha qual clínica do MedX é esta')
    } finally {
      await m.query('ROLLBACK')
    }
  })
})
