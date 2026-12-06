import type { Relogio } from '@fir/domain'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AppModule } from '../app.module'
import { hashDeSenha } from '../autenticacao/senha'
import { apagarClinicaDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'
import { RELOGIO } from '../comum/relogio'
import { registrarCookie } from '../main'

/**
 * **AÇÕES DA EQUIPE NO INDICADOR** (ADR 2026-12-06-acoes-da-equipe-no-indicador).
 *
 * O KPI continua com uma meta só; a ação de cada pessoa é uma meta de pessoa
 * do mês LIGADA ao KPI (`metas_de_pessoa.kpi_id`, 0127). O que se prova:
 * ligar, listar sob o KPI, as recusas (outra clínica, arquivado, KPI que a
 * pessoa não vê), a redação igual à da aba Metas, quem não gere a equipe vendo
 * só as próprias, a cópia do mês levando o vínculo e o desligar com `null`.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'

const SENHA = 'quatro-pedras-no-caminho-largo'
const sufixo = Date.now()
const codigo = `acoes-${sufixo}`
const codigoVizinha = `acoes-viz-${sufixo}`

/** 06/12/2026, 12:00 UTC — 09:00 em `America/Bahia`. O mês padrão é dezembro. */
const relogioDeTeste: Relogio = { agora: () => new Date('2026-12-06T12:00:00.000Z') }
const MES = '2026-12'
const ANTERIOR = '2026-11'

let app: NestFastifyApplication
let migrate: pg.Client
let clinica: string
let vizinha: string
let kpiTicket: string
let kpiArquivado: string
let kpiSoComValores: string
let kpiDaVizinha: string
let fichaDaBruna: string
let fichaDaRita: string
let gestora: string[]
let marta: string[]
let rita: string[]
let rhSemIndicadores: string[]

const srv = () => request(app.getHttpServer())
const cookieDe = (r: { headers: Record<string, string> }): string[] => {
  const v = r.headers['set-cookie'] as unknown
  return Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? [v] : []
}
const entrar = async (usuario: string): Promise<string[]> =>
  cookieDe(await srv().post('/v1/entrar').send({ clinica: codigo, usuario, senha: SENHA }).expect(200))

type Acao = {
  id: string
  fichaId: string
  pessoa: string
  nome: string
  tipo: string
  metaEmDinheiro: string | null
  metaEmNumero: number | null
  realizadoEmDinheiro: string | null
  percentual: number | null
  observacaoDaMeta: string | null
  kpiId: string | null
  kpiNome: string | null
}

const acoes = async (cookie: string[], kpi = kpiTicket, mes?: string) => {
  const r = await srv()
    .get(`/v1/indicadores/kpis/${kpi}/acoes-da-equipe${mes === undefined ? '' : `?mes=${mes}`}`)
    .set('Cookie', cookie)
    .expect(200)
  return r.body as { mes: string; somenteAsMinhas: boolean; acoes: Acao[]; pessoas: { fichaId: string; nome: string }[] }
}

const novaAcao = (corpo: Record<string, unknown>, cookie = gestora, mes = MES) =>
  srv()
    .post(`/v1/metas-de-pessoa/${mes}`)
    .set('Cookie', cookie)
    .send({ fichaId: fichaDaBruna, indicador: 'manual', unidade: 'qtd', metaEmNumero: 10, kpiId: kpiTicket, ...corpo })

const metasDaEquipe = async (mes = MES): Promise<Acao[]> => {
  const r = await srv().get(`/v1/metas-de-pessoa/${mes}`).set('Cookie', gestora).expect(200)
  return (r.body.pessoas as { metas: Acao[] }[]).flatMap((p) => p.metas)
}

beforeAll(async () => {
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)

  const novaClinica = async (cod: string, nome: string) =>
    (await migrate.query<{ id: string }>(`INSERT INTO clinicas (codigo, nome) VALUES ($1, $2) RETURNING id`, [cod, nome]))
      .rows[0]!.id
  clinica = await novaClinica(codigo, 'Clínica das Ações')
  vizinha = await novaClinica(codigoVizinha, 'Clínica Vizinha')

  const perfil = async (chave: string, perms: string[]) =>
    (
      await migrate.query<{ id: string }>(
        `INSERT INTO perfis (clinica_id, chave, nome, perms) VALUES ($1, $2, $3, $4) RETURNING id`,
        [clinica, chave, chave, perms],
      )
    ).rows[0]!.id
  const hash = await hashDeSenha(SENHA)
  const pessoa = async (nome: string, usuario: string, perfilId: string | null) =>
    (
      await migrate.query<{ id: string }>(
        `INSERT INTO pessoas (clinica_id, nome, usuario, senha_hash, admin, perfil_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [clinica, nome, usuario, hash, perfilId === null, perfilId],
      )
    ).rows[0]!.id

  await pessoa('Helena Gestora', 'helena', null)
  // Gere a equipe e vê indicadores, mas NÃO tem `valores`.
  await pessoa('Marta Coordenadora', 'marta', await perfil('pf_coord', ['indicadores', 'pessoas.gerir']))
  // A recepção: vê indicadores, não gere a equipe.
  const ritaId = await pessoa('Rita Recepção', 'rita', await perfil('pf_recepcao', ['indicadores']))
  // RH sem Indicadores: gere metas, não vê KPI nenhum.
  await pessoa('Olga RH', 'olga', await perfil('pf_rh', ['pessoas.gerir', 'valores']))

  const ficha = async (nome: string, pessoaId: string | null) =>
    (
      await migrate.query<{ id: string }>(
        `INSERT INTO fichas_de_pessoa (clinica_id, nome, cargo, pessoa_id) VALUES ($1, $2, 'Recepcionista', $3) RETURNING id`,
        [clinica, nome, pessoaId],
      )
    ).rows[0]!.id
  fichaDaBruna = await ficha('Bruna Rocha', null)
  fichaDaRita = await ficha('Rita Recepção', ritaId)

  const kpiManual = async (cli: string, nome: string, arquivado = false) =>
    (
      await migrate.query<{ id: string }>(
        `INSERT INTO kpis (clinica_id, origem, nome, pilar, unidade, direcao, frequencia, dia_de_lancamento, arquivado_em)
         VALUES ($1, 'manual', $2, 'Financeiro', 'reais', 'maior', 'mensal', 5, $3) RETURNING id`,
        [cli, nome, arquivado ? new Date().toISOString() : null],
      )
    ).rows[0]!.id
  kpiTicket = await kpiManual(clinica, 'Ticket médio da avaliação')
  kpiArquivado = await kpiManual(clinica, 'Indicador antigo', true)
  kpiDaVizinha = await kpiManual(vizinha, 'Ticket da vizinha')
  // Do catálogo, com `permissaoDoValor: 'valores'`: Marta não o vê.
  kpiSoComValores = (
    await migrate.query<{ id: string }>(
      `INSERT INTO kpis (clinica_id, origem, chave_catalogo, nome, frequencia)
       VALUES ($1, 'catalogo', 'despesas_fixas_sobre_recebido', 'Despesas fixas sobre o recebido', 'mensal') RETURNING id`,
      [clinica],
    )
  ).rows[0]!.id

  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(RELOGIO)
    .useValue(relogioDeTeste)
    .compile()
  app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await registrarCookie(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()

  gestora = await entrar('helena')
  marta = await entrar('marta')
  rita = await entrar('rita')
  rhSemIndicadores = await entrar('olga')
})

afterAll(async () => {
  await apagarClinicaDeTeste(migrate, clinica)
  await apagarClinicaDeTeste(migrate, vizinha)
  await migrate.end()
  await app.close()
})

beforeEach(async () => {
  await migrate.query(`DELETE FROM metas_de_pessoa WHERE clinica_id = $1`, [clinica])
})

describe('ligar a meta de pessoa ao KPI e listar sob ele', () => {
  it('cria as ações ligadas e elas aparecem sob o KPI, no mês corrente da clínica', async () => {
    await novaAcao({
      nome: 'Vender o pacote de retorno',
      unidade: 'valor',
      metaEmNumero: null,
      metaEmDinheiro: '300000',
      observacaoDaMeta: 'Bateu: R$ 200 de bônus',
    }).expect(201)
    await novaAcao({ fichaId: fichaDaRita, nome: 'Oferecer avaliação completa', metaEmNumero: 20 }).expect(201)
    // Uma meta SEM KPI não entra na lista do KPI.
    await novaAcao({ nome: 'Outra coisa', kpiId: undefined }).expect(201)

    const r = await acoes(gestora)
    expect(r.mes).toBe(MES)
    expect(r.somenteAsMinhas).toBe(false)
    expect(r.pessoas.map((p) => p.nome)).toEqual(['Bruna Rocha', 'Rita Recepção'])
    expect(r.acoes).toHaveLength(2)
    expect(r.acoes[0]).toMatchObject({
      pessoa: 'Bruna Rocha',
      nome: 'Vender o pacote de retorno',
      tipo: 'valor',
      metaEmDinheiro: '300000',
      observacaoDaMeta: 'Bateu: R$ 200 de bônus',
      kpiId: kpiTicket,
      kpiNome: 'Ticket médio da avaliação',
    })
    expect(r.acoes[1]).toMatchObject({ pessoa: 'Rita Recepção', tipo: 'qtd', metaEmNumero: 20, percentual: null })

    // Na aba Metas, a meta ligada diz a que KPI serve.
    const daEquipe = await metasDaEquipe()
    expect(daEquipe.find((m) => m.nome === 'Vender o pacote de retorno')).toMatchObject({
      kpiId: kpiTicket,
      kpiNome: 'Ticket médio da avaliação',
    })
    expect(daEquipe.find((m) => m.nome === 'Outra coisa')).toMatchObject({ kpiId: null, kpiNome: null })

    // Outro mês, outra lista.
    expect((await acoes(gestora, kpiTicket, ANTERIOR)).acoes).toEqual([])
  })

  it('a escrita vai para a trilha, com o `kpi_id`', async () => {
    await novaAcao({ nome: 'Auditada' }).expect(201)
    const [m] = await metasDaEquipe()
    const r = await migrate.query<{ para: Record<string, unknown> | null }>(
      `SELECT para FROM auditoria WHERE clinica_id = $1 AND entidade = 'metas_de_pessoa' AND entidade_id = $2`,
      [clinica, m!.id],
    )
    expect(r.rows.some((x) => x.para?.['kpi_id'] === kpiTicket)).toBe(true)
  })
})

describe('as recusas', () => {
  it('KPI de outra clínica ou inexistente é 422 — e o banco não aceita nem pelo atalho', async () => {
    await novaAcao({ nome: 'Da vizinha', kpiId: kpiDaVizinha }).expect(422)
    await novaAcao({ nome: 'Fantasma', kpiId: '00000000-0000-4000-8000-000000000000' }).expect(422)
    // A FK composta da 0127 é a segunda camada.
    await expect(
      migrate.query(
        `INSERT INTO metas_de_pessoa (clinica_id, ficha_id, mes, indicador, nome, alvo, unidade_manual, kpi_id)
         VALUES ($1, $2, $3, 'manual', 'Atalho', 1, 'qtd', $4)`,
        [clinica, fichaDaBruna, MES, kpiDaVizinha],
      ),
    ).rejects.toThrow(/meta_de_pessoa_kpi_da_clinica/)
  })

  it('KPI arquivado é 422', async () => {
    await novaAcao({ nome: 'No antigo', kpiId: kpiArquivado }).expect(422)
  })

  it('ligar a um KPI que a pessoa não vê é 403 (sem `indicadores`, ou sem a `permissaoDoValor` dele)', async () => {
    await novaAcao({ nome: 'Sem indicadores' }, rhSemIndicadores).expect(403)
    await novaAcao({ nome: 'Despesas', kpiId: kpiSoComValores }, marta).expect(403)
    // A mesma pessoa liga ao KPI que ela vê.
    await novaAcao({ nome: 'No ticket' }, marta).expect(201)
  })

  it('a leitura de KPI que não existe para a pessoa é 404: outra clínica, arquivado, sem a permissão do valor', async () => {
    await srv().get(`/v1/indicadores/kpis/${kpiDaVizinha}/acoes-da-equipe`).set('Cookie', gestora).expect(404)
    await srv().get(`/v1/indicadores/kpis/${kpiArquivado}/acoes-da-equipe`).set('Cookie', gestora).expect(404)
    await srv().get(`/v1/indicadores/kpis/${kpiSoComValores}/acoes-da-equipe`).set('Cookie', marta).expect(404)
    await srv().get(`/v1/indicadores/kpis/${kpiTicket}/acoes-da-equipe`).set('Cookie', rhSemIndicadores).expect(403)
    await srv().get(`/v1/indicadores/kpis/${kpiTicket}/acoes-da-equipe?mes=dezembro`).set('Cookie', gestora).expect(400)
  })
})

describe('a redação é a da aba Metas', () => {
  it('sem `valores`: nada de dinheiro nem de premiação; o percentual atravessa', async () => {
    await novaAcao({
      nome: 'Vender o pacote',
      unidade: 'valor',
      metaEmNumero: null,
      metaEmDinheiro: '200000',
      observacaoDaMeta: 'Vale-presente de R$ 100',
    }).expect(201)
    const [m] = await metasDaEquipe()
    await srv()
      .put(`/v1/metas-de-pessoa/${MES}/${m!.id}/realizado`)
      .set('Cookie', gestora)
      .send({ realizadoEmDinheiro: '50000' })
      .expect(200)

    const [visto] = (await acoes(marta)).acoes
    expect(visto).toMatchObject({
      tipo: 'valor',
      metaEmDinheiro: null,
      realizadoEmDinheiro: null,
      observacaoDaMeta: null,
      percentual: 25,
      pessoa: 'Bruna Rocha',
    })
    // E com `valores` tudo chega.
    const [completo] = (await acoes(gestora)).acoes
    expect(completo).toMatchObject({ metaEmDinheiro: '200000', realizadoEmDinheiro: '50000', percentual: 25 })
  })

  it('sem `pessoas.gerir`: só as próprias ações, e nenhuma ficha para criar', async () => {
    await novaAcao({ nome: 'Da Bruna' }).expect(201)
    await novaAcao({ fichaId: fichaDaRita, nome: 'Da Rita' }).expect(201)
    const r = await acoes(rita)
    expect(r.somenteAsMinhas).toBe(true)
    expect(r.pessoas).toEqual([])
    expect(r.acoes.map((a) => a.nome)).toEqual(['Da Rita'])
  })
})

describe('copiar o mês e desligar', () => {
  it('copiar leva o vínculo do KPI vivo, e não o do arquivado', async () => {
    await novaAcao({ nome: 'Ação de novembro' }, gestora, ANTERIOR).expect(201)
    await novaAcao({ nome: 'Ligada ao antigo', kpiId: null }, gestora, ANTERIOR).expect(201)
    // Ligada a um KPI que foi arquivado depois: o vínculo fica no banco.
    await migrate.query(`UPDATE metas_de_pessoa SET kpi_id = $2 WHERE clinica_id = $1 AND nome = 'Ligada ao antigo'`, [
      clinica,
      kpiArquivado,
    ])

    await srv().post(`/v1/metas-de-pessoa/${MES}/copiar`).set('Cookie', gestora).send({ de: ANTERIOR }).expect(200)

    const r = await migrate.query<{ nome: string; kpi_id: string | null }>(
      `SELECT nome, kpi_id FROM metas_de_pessoa WHERE clinica_id = $1 AND mes = $2 ORDER BY nome`,
      [clinica, MES],
    )
    expect(r.rows).toEqual([
      { nome: 'Ação de novembro', kpi_id: kpiTicket },
      { nome: 'Ligada ao antigo', kpi_id: null },
    ])
    expect((await acoes(gestora)).acoes.map((a) => a.nome)).toEqual(['Ação de novembro'])
  })

  it('`kpiId: null` desliga; ausente não mexe', async () => {
    await novaAcao({ nome: 'Para desligar' }).expect(201)
    const [m] = await metasDaEquipe()
    const editar = (extra: Record<string, unknown>) =>
      srv()
        .put(`/v1/metas-de-pessoa/${MES}/${m!.id}`)
        .set('Cookie', gestora)
        .send({ indicador: 'manual', nome: 'Para desligar', unidade: 'qtd', metaEmNumero: 12, ...extra })

    await editar({}).expect(200)
    expect((await acoes(gestora)).acoes.map((a) => a.metaEmNumero)).toEqual([12])

    await editar({ kpiId: null }).expect(200)
    expect((await acoes(gestora)).acoes).toEqual([])
    const [depois] = await metasDaEquipe()
    expect(depois).toMatchObject({ kpiId: null, kpiNome: null, metaEmNumero: 12 })

    // E religar pela edição passa pelas mesmas portas.
    await editar({ kpiId: kpiArquivado }).expect(422)
    await editar({ kpiId: kpiTicket }).expect(200)
    expect((await acoes(gestora)).acoes).toHaveLength(1)
  })
})
