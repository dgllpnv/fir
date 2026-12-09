import { type CelulaDaPlanilha, RelogioFixo, diasEntre } from '@fir/domain'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppModule } from '../../app.module'
import { hashDeSenha } from '../../autenticacao/senha'
import { BancoService } from '../../banco/banco.service'
import { declararAtorSistema } from '../../banco/limpeza-de-teste'
import { RELOGIO } from '../../comum/relogio'
import { registrarCookie } from '../../main'
import { marcarFrentesSemParceiro } from './formularios-da-tarefa'
import { LeituraDePlanilhas } from './ler-planilhas'
import { LeitorDePlanilhaEmMemoria } from './leitor-de-planilha-em-memoria'
import { PEDIDO_DE_LEITURA_DA_PLANILHA } from './planilhas-carteira.service'

/**
 * **OS FORMULÁRIOS DOS PARCEIROS NA TAREFA** (W3; ADR
 * 2026-12-07-formularios-dos-parceiros-na-tarefa), contra Postgres real.
 *
 * A tarefa de envio de sexta, 04/12, fala da semana de 30/11. O worker lê a
 * planilha (fixture do seam, sem Google) e marca as frentes cujo parceiro
 * respondeu; a lista de tarefas diz, por frente, se respondeu e quando.
 *
 * Clientes SEM clínica e SEM `status` (ficam `onboarding`): nenhum job de
 * outro arquivo os varre.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'
const SENHA = 'quatro-pedras-no-caminho'
const sufixo = randomBytes(4).toString('hex')
const novoIdDaPlanilha = (): string => `1Teste${randomBytes(16).toString('hex')}`

// Segunda-feira, 07/12/2026, 12:00 na Bahia.
const AGORA = new Date('2026-12-07T15:00:00Z')
const WHATSAPP = '71987654321'

let app: NestFastifyApplication
let migrate: pg.Client
let banco: BancoService
const ids = {
  grupo: '',
  cliente: '',
  semPlanilha: '',
  geral: '',
  rotinaEnvio: '',
  rotinaValidacao: '',
  rotinaFluxo: '',
  tarefa: '',
  validacao: '',
  fluxo: '',
  tarefaSemPlanilha: '',
  parcial: '',
  parcialEnvio: '',
  parcialValidacao: '',
  parcialFluxo: '',
}
const ID_DA_PLANILHA = novoIdDaPlanilha()
let cookie = ''

const http = () => request(app.getHttpServer())

/** Número de série do Sheets ao meio-dia do dia. */
const serie = (dia: string): CelulaDaPlanilha => ({ numeroDecimal: `${diasEntre('1899-12-30', dia)}.5` })
const n = (x: number): CelulaDaPlanilha => ({ numeroDecimal: String(x) })

const FRENTES = ['financeiro', 'comercial', 'trafego', 'marketing'] as const
const ROTULO = { financeiro: 'Financeiro', comercial: 'Comercial', trafego: 'Tráfego pago', marketing: 'Marketing' }

const abaFinanceiro = (dias: string[]) => ({
  titulo: 'Financeiro',
  linhas: [
    ['Carimbo de data/hora', 'Faturamento da semana (R$)', 'Valor recebido (R$)', 'Despesas pagas (R$)', 'Análise estratégica'],
    ...dias.map((d) => [serie(d), n(42000.5), n(38000), n(25000), 'ok']),
  ],
})
const abaComercial = (dias: string[]) => ({
  titulo: 'Comercial',
  linhas: [['Carimbo de data/hora', 'Quantos leads chegaram do site?'], ...dias.map((d) => [serie(d), n(28)])],
})
const abaTrafego = (dias: string[]) => ({
  titulo: 'Tráfego pago',
  linhas: [['Carimbo de data/hora', 'Quantas campanhas rodaram na semana?'], ...dias.map((d) => [serie(d), n(3)])],
})
const abaMarketing = (dias: string[]) => ({
  titulo: 'Marketing',
  linhas: [['Carimbo de data/hora', 'Novos seguidores na semana'], ...dias.map((d) => [serie(d), n(40)])],
})

async function criarTarefa(rotina: string, cliente: string, prazo: string): Promise<string> {
  const t = await migrate.query<{ id: string }>(
    `INSERT INTO tarefas_internas (titulo, grupo_id, cliente_carteira_id, prazo, rotina_interna_id, responsavel_usuario_gestao_id)
     VALUES ('Enviar os formulários semanais aos parceiros', $1, $2, $3, $4, $5) RETURNING id`,
    [ids.grupo, cliente, prazo, rotina, ids.geral],
  )
  const id = t.rows[0]!.id
  let ordem = 1
  for (const f of FRENTES) {
    await migrate.query(
      'INSERT INTO itens_de_tarefa_interna (tarefa_interna_id, ordem, rotulo, frente) VALUES ($1, $2, $3, $4)',
      [id, ordem++, ROTULO[f], f],
    )
  }
  return id
}

const itens = async (tarefa: string) =>
  (
    await migrate.query<{ frente: string; feito: boolean; feito_por_usuario_gestao_id: string | null }>(
      'SELECT frente, feito, feito_por_usuario_gestao_id FROM itens_de_tarefa_interna WHERE tarefa_interna_id = $1 ORDER BY ordem',
      [tarefa],
    )
  ).rows

const statusDa = async (tarefa: string) =>
  (await migrate.query<{ status: string }>('SELECT status FROM tarefas_internas WHERE id = $1', [tarefa])).rows[0]!.status

beforeAll(async () => {
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)
  const um = async (sql: string, p: unknown[]): Promise<string> => (await migrate.query<{ id: string }>(sql, p)).rows[0]!.id

  ids.grupo = await um('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Formulários ${sufixo}`])
  ids.cliente = await um(
    `INSERT INTO clientes_carteira (grupo_id, nome, produto) VALUES ($1, 'Cliente Exemplo', 'Consultoria') RETURNING id`,
    [ids.grupo],
  )
  ids.semPlanilha = await um(
    `INSERT INTO clientes_carteira (grupo_id, nome, produto) VALUES ($1, 'Cliente Sem Planilha', 'Consultoria') RETURNING id`,
    [ids.grupo],
  )
  const hash = await hashDeSenha(SENHA)
  ids.geral = await um(
    `INSERT INTO usuarios_gestao (usuario, nome, senha_hash, escopo, grupo_id) VALUES ($1, 'Firmare', $2, 'geral', NULL) RETURNING id`,
    [`formularios.${sufixo}`, hash],
  )
  for (const cliente of [ids.cliente, ids.semPlanilha]) {
    for (const f of FRENTES) {
      await migrate.query(
        `INSERT INTO parceiros_do_cliente (grupo_id, cliente_carteira_id, frente, nome, whatsapp, link_formulario)
         VALUES ($1, $2, $3, $4, $5, 'https://docs.google.com/forms/d/e/exemplo/viewform')`,
        [ids.grupo, cliente, f, `Parceiro ${ROTULO[f]}`, f === 'marketing' ? null : WHATSAPP],
      )
    }
  }
  await migrate.query(
    `UPDATE parceiros_do_cliente SET nao_contatar = true, nao_contatar_em = now() WHERE cliente_carteira_id = $1 AND frente = 'trafego'`,
    [ids.cliente],
  )
  ids.rotinaEnvio = await um(
    `INSERT INTO rotinas_internas (titulo, grupo_id, frequencia, escopo_aplicacao, inicio, dia_semana, envio)
     VALUES ('Enviar os formulários semanais aos parceiros', $1, 'semanal', 'por_cliente', '2026-11-02', 5, true) RETURNING id`,
    [ids.grupo],
  )
  ids.rotinaValidacao = await um(
    `INSERT INTO rotinas_internas (titulo, grupo_id, frequencia, escopo_aplicacao, inicio, dia_semana, frentes)
     VALUES ('Validar os dados', $1, 'semanal', 'por_cliente', '2026-11-02', 1, true) RETURNING id`,
    [ids.grupo],
  )
  // "Envio aos parceiros" com mensagem própria (como o relatório de fluxo de
  // caixa em produção): não é a rotina dos formulários.
  ids.rotinaFluxo = await um(
    `INSERT INTO rotinas_internas (titulo, grupo_id, frequencia, escopo_aplicacao, inicio, dia_semana, envio, mensagem)
     VALUES ('Enviar o relatório de fluxo de caixa', $1, 'semanal', 'por_cliente', '2026-11-02', 1, true, 'fluxo') RETURNING id`,
    [ids.grupo],
  )
  ids.tarefa = await criarTarefa(ids.rotinaEnvio, ids.cliente, '2026-12-04')
  ids.validacao = await criarTarefa(ids.rotinaValidacao, ids.cliente, '2026-12-07')
  ids.fluxo = await criarTarefa(ids.rotinaFluxo, ids.cliente, '2026-12-07')
  ids.tarefaSemPlanilha = await criarTarefa(ids.rotinaEnvio, ids.semPlanilha, '2026-12-04')
  // Cliente com parceiro só no Financeiro (com formulário) e um nome sem
  // formulário no Marketing: o caso de 4 dos 6 clientes em produção (08/12).
  ids.parcial = await um(
    `INSERT INTO clientes_carteira (grupo_id, nome, produto) VALUES ($1, 'Cliente Parcial', 'Consultoria') RETURNING id`,
    [ids.grupo],
  )
  await migrate.query(
    `INSERT INTO parceiros_do_cliente (grupo_id, cliente_carteira_id, frente, nome, whatsapp, link_formulario)
     VALUES ($1, $2, 'financeiro', 'Parceiro Financeiro', $3, 'https://docs.google.com/forms/d/e/exemplo/viewform'),
            ($1, $2, 'marketing', 'Agência sem formulário', NULL, NULL)`,
    [ids.grupo, ids.parcial, WHATSAPP],
  )
  ids.parcialEnvio = await criarTarefa(ids.rotinaEnvio, ids.parcial, '2026-12-04')
  ids.parcialValidacao = await criarTarefa(ids.rotinaValidacao, ids.parcial, '2026-12-07')
  ids.parcialFluxo = await criarTarefa(ids.rotinaFluxo, ids.parcial, '2026-12-07')
  await migrate.query(
    `INSERT INTO planilhas_do_cliente (cliente_carteira_id, grupo_id, spreadsheet_id, link) VALUES ($1, $2, $3, $4)`,
    [ids.cliente, ids.grupo, ID_DA_PLANILHA, `https://docs.google.com/spreadsheets/d/${ID_DA_PLANILHA}/edit`],
  )

  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PEDIDO_DE_LEITURA_DA_PLANILHA)
    .useValue({ pedir: async () => undefined })
    .overrideProvider(RELOGIO)
    .useValue(new RelogioFixo(AGORA))
    .compile()
  app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await registrarCookie(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  banco = new BancoService()
  const r = await http().post('/v1/carteira/entrar').send({ usuario: `formularios.${sufixo}`, senha: SENHA }).expect(200)
  const v = r.headers['set-cookie'] as unknown
  cookie = (Array.isArray(v) ? (v as string[]) : [String(v)]).map((c) => c.split(';')[0]!).join('; ')
})

afterAll(async () => {
  await declararAtorSistema(migrate)
  const tarefas = [
    ids.tarefa,
    ids.validacao,
    ids.fluxo,
    ids.tarefaSemPlanilha,
    ids.parcialEnvio,
    ids.parcialValidacao,
    ids.parcialFluxo,
  ].filter(Boolean)
  await migrate.query('DELETE FROM envios_de_mensagem WHERE tarefa_interna_id = ANY($1)', [tarefas])
  await migrate.query('DELETE FROM itens_de_tarefa_interna WHERE tarefa_interna_id = ANY($1)', [tarefas])
  await migrate.query('DELETE FROM tarefas_internas WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM rotinas_internas WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM planilhas_do_cliente WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM parceiros_do_cliente WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM auditoria_da_carteira WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM clientes_carteira WHERE grupo_id = $1', [ids.grupo])
  await migrate.query('DELETE FROM sessoes_de_carteira WHERE usuario_gestao_id = $1', [ids.geral])
  await migrate.query('DELETE FROM tentativas_de_carteira WHERE identificador = $1', [`formularios.${sufixo}`])
  await migrate.query('DELETE FROM usuarios_gestao WHERE id = $1', [ids.geral])
  await migrate.query('DELETE FROM grupos WHERE id = $1', [ids.grupo])
  await migrate.end()
  await banco?.onModuleDestroy()
  await app?.close()
})

type Formulario = {
  situacao: string
  respondidoEm: { dia: string; hora: string } | null
  lidaEm: { dia: string; hora: string } | null
  parceiro: string | null
  temWhatsapp: boolean
  naoContatar: boolean
  ultimoEnvioEm: { dia: string; hora: string } | null
}
type Item = { frente: string | null; feito: boolean; formulario: Formulario | null }

async function itensNaLista(tarefa: string): Promise<{ corpo: string; itens: Item[] }> {
  const r = await http().get('/v1/carteira/tarefas-internas?responsavel=todas').set('cookie', cookie).expect(200)
  const todas = [...r.body.tarefas, ...r.body.concluidasRecentes] as { id: string; itens: Item[] }[]
  const t = todas.find((x) => x.id === tarefa)
  expect(t).toBeDefined()
  return { corpo: JSON.stringify(r.body), itens: t!.itens }
}

describe('antes da primeira leitura', () => {
  it('a planilha cadastrada e nunca lida diz "sem planilha", não "não respondeu"', async () => {
    const { itens } = await itensNaLista(ids.tarefa)
    expect(itens.map((i) => i.formulario?.situacao)).toEqual(['sem_planilha', 'sem_planilha', 'sem_planilha', 'sem_planilha'])
    expect(itens[0]!.formulario!.lidaEm).toBeNull()
  })
})

describe('a leitura marca as frentes que responderam (só na tarefa de envio)', () => {
  it('respondeu na semana da tarefa → marcada pelo sistema; de outra semana ou sem aba → aberta', async () => {
    const leitor = new LeitorDePlanilhaEmMemoria().com(ID_DA_PLANILHA, [
      // Sábado 05/12: semana de 30/11. ✓
      abaFinanceiro(['2026-11-28', '2026-12-05']),
      // Quinta 03/12: ainda conta para a semana de 23/11. ✗
      abaComercial(['2026-12-03']),
      // Segunda 07/12 de manhã: semana de 30/11. ✓
      abaMarketing(['2026-12-07']),
      // Sem aba de tráfego. ✗
    ])
    const leitura = new LeituraDePlanilhas(banco, leitor, new RelogioFixo(AGORA))
    expect(await leitura.lerCliente(ids.cliente)).toEqual({ tipo: 'lida' })

    expect(await itens(ids.tarefa)).toEqual([
      { frente: 'financeiro', feito: true, feito_por_usuario_gestao_id: null },
      { frente: 'comercial', feito: false, feito_por_usuario_gestao_id: null },
      { frente: 'trafego', feito: false, feito_por_usuario_gestao_id: null },
      { frente: 'marketing', feito: true, feito_por_usuario_gestao_id: null },
    ])
    expect(await statusDa(ids.tarefa)).toBe('pendente')
    // A validação é gente conferindo os dados: a planilha não marca.
    expect((await itens(ids.validacao)).every((i) => !i.feito)).toBe(true)
    // O relatório de fluxo de caixa também vai aos parceiros, mas não é o
    // formulário: a resposta do formulário não marca a caixa dele.
    expect((await itens(ids.fluxo)).every((i) => !i.feito)).toBe(true)
    expect(await statusDa(ids.fluxo)).toBe('pendente')

    // Reler três vezes não muda nada (idempotente).
    for (let i = 0; i < 3; i++) await leitura.lerCliente(ids.cliente)
    expect((await itens(ids.tarefa)).map((i) => i.feito)).toEqual([true, false, false, true])
  })

  it('a lista diz, por frente, se respondeu e quando — sem telefone e sem número da planilha', async () => {
    const { corpo, itens } = await itensNaLista(ids.tarefa)
    const porFrente = Object.fromEntries(itens.map((i) => [i.frente, i.formulario]))
    expect(porFrente['financeiro']).toEqual({
      situacao: 'respondido',
      respondidoEm: { dia: '2026-12-05', hora: '12:00' },
      lidaEm: { dia: '2026-12-07', hora: '12:00' },
      parceiro: 'Parceiro Financeiro',
      temWhatsapp: true,
      naoContatar: false,
      ultimoEnvioEm: null,
    })
    expect(porFrente['comercial']).toMatchObject({ situacao: 'nao_respondido', respondidoEm: null })
    // A planilha deste cliente não tem a aba de Tráfego: "não dá para saber", nunca "não respondeu".
    expect(porFrente['trafego']).toMatchObject({ situacao: 'sem_aba', naoContatar: true })
    expect(porFrente['marketing']).toMatchObject({ situacao: 'respondido', temWhatsapp: false })
    expect(corpo).not.toContain(WHATSAPP)
    expect(corpo).not.toContain('42000')
    expect(corpo).not.toContain('4200050')
  })

  it('a tarefa do fluxo de caixa não leva formulário (nem o botão "Enviar formulário")', async () => {
    const { itens } = await itensNaLista(ids.fluxo)
    expect(itens.map((i) => i.formulario)).toEqual([null, null, null, null])
  })

  it('cliente sem planilha: "sem planilha" em todas as frentes, e nada marcado', async () => {
    const { itens } = await itensNaLista(ids.tarefaSemPlanilha)
    expect(itens.every((i) => i.formulario?.situacao === 'sem_planilha' && !i.feito)).toBe(true)
  })

  it('o sistema nunca desmarca: a caixa marcada à mão continua marcada', async () => {
    await http()
      .post(`/v1/carteira/tarefas-internas/${ids.tarefa}/itens/${(await idDoItem(ids.tarefa, 'comercial'))}`)
      .set('cookie', cookie)
      .send({ feito: true })
      .expect(200)
    const leitura = new LeituraDePlanilhas(
      banco,
      new LeitorDePlanilhaEmMemoria().com(ID_DA_PLANILHA, [abaFinanceiro(['2026-11-28'])]),
      new RelogioFixo(AGORA),
    )
    await leitura.lerCliente(ids.cliente)
    expect((await itens(ids.tarefa)).map((i) => i.feito)).toEqual([true, true, false, true])
  })

  it('a última frente respondida conclui a tarefa', async () => {
    const leitura = new LeituraDePlanilhas(
      banco,
      new LeitorDePlanilhaEmMemoria().com(ID_DA_PLANILHA, [
        abaFinanceiro(['2026-12-05']),
        abaComercial(['2026-12-03']),
        abaTrafego(['2026-12-06']),
        abaMarketing(['2026-12-07']),
      ]),
      new RelogioFixo(AGORA),
    )
    await leitura.lerCliente(ids.cliente)
    expect((await itens(ids.tarefa)).every((i) => i.feito)).toBe(true)
    expect(await statusDa(ids.tarefa)).toBe('concluida')
    const trilha = await migrate.query<{ ator_tipo: string }>(
      `SELECT DISTINCT ator_tipo FROM auditoria_do_painel
        WHERE entidade = 'itens_de_tarefa_interna' AND entidade_id = $1 AND acao = 'alterou'`,
      [await idDoItem(ids.tarefa, 'trafego')],
    )
    expect(trilha.rows).toEqual([{ ator_tipo: 'sistema' }])
  })
})

describe('frente sem parceiro com formulário: "não se aplica" (08/12)', () => {
  const rodarMarcador = () =>
    banco.nasTabelasDaCarteiraComEscopo('geral', null, (c) => marcarFrentesSemParceiro(c, [ids.grupo]))

  it('o marcador marca só as frentes sem formulário, e só na rotina dos formulários', async () => {
    expect(await rodarMarcador()).toBe(3)
    expect(await itens(ids.parcialEnvio)).toEqual([
      { frente: 'financeiro', feito: false, feito_por_usuario_gestao_id: null },
      { frente: 'comercial', feito: true, feito_por_usuario_gestao_id: null },
      { frente: 'trafego', feito: true, feito_por_usuario_gestao_id: null },
      { frente: 'marketing', feito: true, feito_por_usuario_gestao_id: null },
    ])
    expect(await statusDa(ids.parcialEnvio)).toBe('pendente')
    // Validação e fluxo de caixa não são a rotina dos formulários.
    expect((await itens(ids.parcialValidacao)).every((i) => !i.feito)).toBe(true)
    expect((await itens(ids.parcialFluxo)).every((i) => !i.feito)).toBe(true)
    // Rodar de novo não marca nada (idempotente).
    expect(await rodarMarcador()).toBe(0)
  })

  it('a lista diz "sem parceiro" nessas frentes, sem botão possível', async () => {
    const { itens: lista } = await itensNaLista(ids.parcialEnvio)
    const porFrente = Object.fromEntries(lista.map((i) => [i.frente, i.formulario]))
    expect(porFrente['financeiro']).toMatchObject({ situacao: 'sem_planilha', parceiro: 'Parceiro Financeiro' })
    expect(porFrente['comercial']).toMatchObject({ situacao: 'sem_parceiro', respondidoEm: null })
    // Um nome sem link não é formulário.
    expect(porFrente['marketing']).toMatchObject({ situacao: 'sem_parceiro', parceiro: 'Agência sem formulário' })
  })

  it('com a frente que tem parceiro marcada, a tarefa conclui', async () => {
    await http()
      .post(`/v1/carteira/tarefas-internas/${ids.parcialEnvio}/itens/${await idDoItem(ids.parcialEnvio, 'financeiro')}`)
      .set('cookie', cookie)
      .send({ feito: true })
      .expect(200)
    expect(await statusDa(ids.parcialEnvio)).toBe('concluida')
  })
})

describe('a mensagem enviada na sexta vale para a validação de segunda', () => {
  it('o formulário enviado na tarefa de 04/12 aparece na validação de 07/12 (mesma semana): o botão vira "Cobrar"', async () => {
    await migrate.query(
      `INSERT INTO envios_de_mensagem
         (grupo_id, cliente_carteira_id, tarefa_interna_id, destinatario, frente, origem, chave,
          enviada_em, por_usuario_gestao_id, chave_idempotencia)
       VALUES ($1, $2, $3, 'parceiro', 'financeiro', 'modelo', 'formulario', '2026-12-04T13:00:00Z', $4, gen_random_uuid())`,
      [ids.grupo, ids.parcial, ids.parcialEnvio, ids.geral],
    )
    const { itens: lista } = await itensNaLista(ids.parcialValidacao)
    const financeiro = lista.find((i) => i.frente === 'financeiro')!.formulario!
    expect(financeiro.ultimoEnvioEm).toEqual({ dia: '2026-12-04', hora: '10:00' })
  })
})

async function idDoItem(tarefa: string, frente: string): Promise<string> {
  const r = await migrate.query<{ id: string }>(
    'SELECT id FROM itens_de_tarefa_interna WHERE tarefa_interna_id = $1 AND frente = $2',
    [tarefa, frente],
  )
  return r.rows[0]!.id
}
