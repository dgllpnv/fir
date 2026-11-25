import type { Relogio } from '@fir/domain'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hashDeSenha } from '../autenticacao/senha'
import { BancoService } from '../banco/banco.service'
import type { ClinicaId } from '../banco/clinica-id'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'
import { escolherNoMedxParaTeste } from '../integracoes/__tests__/escolha-de-teste'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from '../integracoes/cofre-de-integracoes'
import { AgendaDoMedx } from '../integracoes/medx/agenda-do-medx'
import { ErroDoMedx } from '../integracoes/medx/erros'
import { LeitorDoMedx } from '../integracoes/medx/leitor-do-medx'
import { RitmoDaContaDoMedx } from '../integracoes/medx/ritmo-da-conta'
import type { Transporte } from '../integracoes/medx/transporte'
import { AGORA, type Cenario, FUSO, montarCenario } from '../tarefas/__tests__/cenario'
import { PEDIDO_DE_SINCRONIZACAO } from './agenda-externa.service'
import { SincronizacaoDaAgenda } from './sincronizacao'

/**
 * A REVISÃO DA AGENDA DO MEDX NO BALCÃO (spec `medx-o-que-e-desta-clinica`
 * R5, LG-7, NG-7 b, R8; ticket T6a; dívida D-L6), pela HTTP da API, contra
 * Postgres REAL e um MedX falso.
 *
 * Seams: "HTTP da API" e "repositórios sobre Postgres real". A agenda é lida
 * pelo caminho de produção (`AgendaDoMedx` + a conciliação).
 *
 * Duas clínicas do MESMO grupo na MESMA conta: A lê o setor 501, B o 502.
 * As rotas exigem `jornada` (T6c): `beatriz` (supervisão: `jornada` e
 * `tarefas.equipe`) decide tudo; `juliana` (Recepção: `jornada`, sem
 * `tarefas.equipe`) lista e mantém, mas não é quem solicitou o cartão, então a
 * exclusão de sempre a recusa; `gil` tem `config` e nada mais — sem `jornada`,
 * 403 em toda rota; `helena` é a administradora de B.
 */
type Ag = { inicio: string; paciente: number; nome: string; setor: number }

const CHAVE = 'medx_chave_da_revisao_0123456789abcdef'
const CHAVE_DE_OUTRA_CONTA = 'medx_chave_de_outra_conta_revisao_0123'
const SETOR_A = 501
const SETOR_B = 502
const SETOR_NOVO = 503
const NOME_DO_SETOR = 'Sala Secreta da Revisao'
const SENHA = 'senha-de-teste-da-revisao'
const URL_APP = process.env['DATABASE_URL'] ?? 'postgresql://fir_app:fir_local_dev@127.0.0.1:4832/fir'

let c: Cenario
let banco: BancoService
let A: ClinicaId
let B: ClinicaId
let operador: string
let grupo: string
const contas: string[] = []
const cookies: Record<string, string[]> = {}
const relogio: { instante: Date } & Relogio = {
  instante: AGORA,
  agora() {
    return this.instante
  },
}
let medx: { agenda: Map<number, Ag>; contatos: Map<number, { celular?: string }> }

const transporte: Transporte = async (p) => {
  if (p.metodo === 'POST' && p.caminho === '/token') {
    return JSON.stringify({ accessToken: 'jwt', expiresInSeconds: 900, scope: 'agenda:read contatos:details:read financas:read' })
  }
  if (p.caminho === '/agenda/agendamentos/detalhes') {
    const de = p.query?.['Inicio'] ?? ''
    const ate = p.query?.['Fim'] ?? ''
    const setor = Number(p.query?.['SetorId'])
    const itens = [...medx.agenda.entries()]
      .filter(([, a]) => a.inicio >= de && a.inicio < ate && a.setor === setor)
      .sort(([x], [y]) => x - y)
    return JSON.stringify({
      items: itens.map(([id, a]) => ({
        id,
        inicio: a.inicio,
        paciente: { id: a.paciente, nome: a.nome },
        procedimentoId: null,
        status: { id: 1, nome: 'Agendado' },
        setor: { id: a.setor, nome: NOME_DO_SETOR },
        profissional: { id: 9, nome: 'Dra. Profissional' },
      })),
      page: { limit: 100, hasMore: false, nextCursor: null },
    })
  }
  const porId = /^\/agenda\/agendamentos\/(-?\d+)$/.exec(p.caminho)
  if (porId) {
    const a = medx.agenda.get(Number(porId[1]))
    if (a === undefined) throw new ErroDoMedx('nao_encontrado')
    return JSON.stringify({ id: Number(porId[1]), inicio: a.inicio, status: { id: 1 }, setor: { id: a.setor, nome: NOME_DO_SETOR } })
  }
  const contato = /^\/contatos\/(-?\d+)$/.exec(p.caminho)
  if (contato) {
    const ct = medx.contatos.get(Number(contato[1]))
    if (ct === undefined) throw new ErroDoMedx('nao_encontrado')
    return JSON.stringify({ id: Number(contato[1]), dados: ct })
  }
  throw new Error(`rota inesperada ${p.caminho}`)
}

const semRitmo = () => new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 1000, porHora: 1000 })
let sinc: SincronizacaoDaAgenda
const rodar = (clinica: ClinicaId) => sinc.sincronizarClinica(clinica, FUSO)

const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await c.migrate.query<T>(sql, params)).rows
const contar = async (sql: string, params: unknown[] = []) => Number((await q<{ n: string }>(sql, params))[0]!.n)
const posses = (clinica: string) =>
  contar('SELECT count(*)::text AS n FROM posse_de_agendamento_externo WHERE clinica_id = $1', [clinica])
const tarefasDe = (clinica: string) => contar('SELECT count(*)::text AS n FROM tarefas WHERE clinica_id = $1', [clinica])
const ativos = (clinica: string) =>
  contar(
    `SELECT count(*)::text AS n FROM tarefas WHERE clinica_id = $1 AND etapa IS NOT NULL AND status = 'aberta' AND excluida_em IS NULL`,
    [clinica],
  )
const escolhaDe = async (clinica: string) =>
  (await q<{ escolha_id: string }>('SELECT escolha_id FROM integracoes_da_clinica WHERE clinica_id = $1', [clinica]))[0]!
    .escolha_id
const trocarSetor = (clinica: string, setor: number) =>
  c.migrate.query('UPDATE integracoes_da_clinica SET setor_id = $2 WHERE clinica_id = $1', [clinica, setor])
const cartaoDoPaciente = async (clinica: string, nome: string) =>
  (
    await q<{ id: string; etapa: string; status: string; historico: unknown; excluida_em: Date | null; prazo: string }>(
      `SELECT t.id, t.etapa::text AS etapa, t.status::text AS status, t.historico, t.excluida_em, t.prazo::text AS prazo
         FROM tarefas t JOIN pacientes p ON p.id = t.paciente_id WHERE t.clinica_id = $1 AND p.nome = $2`,
      [clinica, nome],
    )
  )[0]!

const http = () => request(c.app.getHttpServer())
const pegar = (caminho: string, quem: string) => http().get(caminho).set('Cookie', cookies[quem]!)
const decidir = (caminho: string, corpo: Record<string, unknown>, quem: string) =>
  http().put(caminho).set('Cookie', cookies[quem]!).send(corpo)
const FORA = '/v1/agenda-externa/fora-do-filtro'
const REVISAO = '/v1/agenda-externa/cartoes-em-revisao'

async function ligar(clinica: ClinicaId, setor: number, responsavel: string, contaDoMedx?: string, chave = CHAVE): Promise<string> {
  const s = SeloDeIntegracoes.doAmbiente()
  const selo = s.selar(clinica, 'medx', chave)
  await c.migrate.query(
    `INSERT INTO integracoes_da_clinica
       (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave,
        termo_assinado_em, termo_assinado_por, termo_versao, verificacao, verificada_em, usuario_externo_id,
        escopos, unidades_externas, status_de_cancelado)
     VALUES ($1, 'medx', $2, $3, 'cdef', $4, '2026-10-01', 'Dra. X', 'v1', 'ok', now(), 'usuario-medx',
             '{agenda:read,contatos:details:read,financas:read}', 2, '{6}')`,
    [clinica, selo.cifrado, selo.versao, s.impressao('medx', chave)],
  )
  const e = await escolherNoMedxParaTeste(c.migrate, clinica, { agenda: true }, contaDoMedx)
  if (!contas.includes(e.contaDoMedxId)) contas.push(e.contaDoMedxId)
  await trocarSetor(clinica, setor)
  await c.migrate.query(
    `INSERT INTO agendas_externas (clinica_id, provedor, url_secreta, responsavel_id) VALUES ($1, 'medx', NULL, $2)`,
    [clinica, responsavel],
  )
  return e.contaDoMedxId
}

/** O Operador marca a escolha (inativa) como errada, pela função do painel (0118). */
async function marcarComoErrada(clinica: string, escolha: string): Promise<number> {
  await c.migrate.query('BEGIN')
  try {
    await c.migrate.query(`SELECT set_config('app.clinica_id', $1, true)`, [clinica])
    const r = await c.migrate.query<{ n: number }>(`SELECT marcar_escolha_do_medx_como_errada($1, 'setor errado') AS n`, [escolha])
    await c.migrate.query('COMMIT')
    return r.rows[0]!.n
  } catch (e) {
    await c.migrate.query('ROLLBACK')
    throw e
  }
}

async function entrar(codigo: string, usuario: string): Promise<string[]> {
  const r = await http().post('/v1/entrar').send({ clinica: codigo, usuario, senha: SENHA }).expect(200)
  const v = r.headers['set-cookie'] as unknown
  return Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? [v] : []
}

const TABELAS = [
  'cartoes_em_revisao_do_medx',
  'escolhas_erradas_do_medx',
  'ciclos_da_agenda_externa',
  'pacientes_externos',
  'compromissos_externos',
  'posse_de_agendamento_externo',
  'supressoes_de_agenda_externa',
  'agendas_externas',
  'integracoes_da_clinica',
]

let responsavelDeB: string

beforeAll(async () => {
  c = await montarCenario('medx-revisao', [{ token: PEDIDO_DE_SINCRONIZACAO, valor: { pedir: async () => undefined } }])
  banco = new BancoService()
  A = c.clinica as ClinicaId
  B = c.outraClinica as ClinicaId
  const sufixo = randomBytes(4).toString('hex')
  operador = (await q<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', 'x') RETURNING id`, [`medx.revisao.${sufixo}`]))[0]!.id
  grupo = (await q<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo revisão ${sufixo}`]))[0]!.id
  await c.migrate.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])
  for (const clinica of [A, B]) {
    await c.migrate.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [clinica, grupo, operador])
  }
  await declararAtorSistema(c.migrate)

  // As pessoas desta suíte, com senha conhecida.
  const hash = await hashDeSenha(SENHA)
  const perfilSoConfig = (await q<{ id: string }>(
    `INSERT INTO perfis (clinica_id, chave, nome, perms) VALUES ($1, 'pf_cfg', 'Só configurações', ARRAY['config']) RETURNING id`,
    [A],
  ))[0]!.id
  await c.migrate.query(`UPDATE pessoas SET senha_hash = $2 WHERE clinica_id = $1 AND usuario IN ('beatriz', 'juliana')`, [A, hash])
  await c.migrate.query(
    `INSERT INTO pessoas (clinica_id, nome, usuario, senha_hash, perfil_id) VALUES ($1, 'Gil', 'gil', $2, $3)`,
    [A, hash, perfilSoConfig],
  )
  responsavelDeB = (await q<{ id: string }>(
    `INSERT INTO pessoas (clinica_id, nome, usuario, senha_hash, admin) VALUES ($1, 'Helena', 'helena', $2, true) RETURNING id`,
    [B, hash],
  ))[0]!.id
  const codigos = await q<{ id: string; codigo: string }>('SELECT id, codigo FROM clinicas WHERE id = ANY($1)', [[A, B]])
  const codigo = (id: string) => codigos.find((x) => x.id === id)!.codigo
  for (const quem of ['beatriz', 'juliana', 'gil']) cookies[quem] = await entrar(codigo(A), quem)
  cookies['helena'] = await entrar(codigo(B), 'helena')
})

afterAll(async () => {
  for (const t of TABELAS) await c.migrate.query(`DELETE FROM ${t} WHERE clinica_id = ANY($1)`, [[A, B]])
  await banco.onModuleDestroy()
  await c.app.close()
  await declararAtorSistema(c.migrate)
  await apagarClinicaDeTeste(c.migrate, A)
  await apagarClinicaDeTeste(c.migrate, B)
  await c.migrate.query('DELETE FROM grupos WHERE id = $1', [grupo])
  await c.migrate.query('DELETE FROM contas_do_medx WHERE id = ANY ($1::uuid[])', [contas])
  await apagarOperadorDeTeste(c.migrate, operador)
  await c.migrate.end()
})

beforeEach(async () => {
  relogio.instante = AGORA
  sinc = new SincronizacaoDaAgenda(
    banco,
    relogio,
    async () => '',
    new AgendaDoMedx(banco, AberturaDeIntegracoes.doAmbiente(), new LeitorDoMedx(transporte), ImpressoesDeIntegracoes.doAmbiente(), semRitmo()),
  )
  medx = { agenda: new Map(), contatos: new Map() }
  for (const t of TABELAS) await c.migrate.query(`DELETE FROM ${t} WHERE clinica_id = ANY($1)`, [[A, B]])
  await c.migrate.query('DELETE FROM recebimentos WHERE clinica_id = ANY($1)', [[A, B]])
  await c.migrate.query('DELETE FROM tarefas WHERE clinica_id = ANY($1) AND id <> $2', [[A, B], c.tarefaDaOutra])
  await c.migrate.query('DELETE FROM pacientes WHERE clinica_id = ANY($1) AND NOT (id = ANY($2))', [
    [A, B],
    [...Object.values(c.pacientes), c.pacienteDaOutra],
  ])
  const conta = await ligar(A, SETOR_A, c.pessoas['beatriz']!)
  await ligar(B, SETOR_B, responsavelDeB, conta)
})

/** Duas consultas futuras em A; A troca de setor, e B passa a ler o setor antigo de A. */
async function aTrocouDeSetor(): Promise<void> {
  medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
  medx.agenda.set(1002, { inicio: '2026-10-26T14:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_A })
  expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 2 } })
  await trocarSetor(A, SETOR_NOVO)
  await trocarSetor(B, SETOR_A)
  expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, deOutraClinica: 2 } })
}

/** O que nunca atravessa: setor (nome e id), id do MedX, a escolha, a impressão, nada de B. */
async function semNadaQueNaoPode(corpo: unknown): Promise<void> {
  const texto = JSON.stringify(corpo)
  expect(texto).not.toContain(NOME_DO_SETOR)
  for (const n of [SETOR_A, SETOR_B, SETOR_NOVO, 1001, 1002, 601, 602]) expect(texto).not.toMatch(new RegExp(`\\b${n}\\b`))
  const integ = await q<{ escolha_id: string | null; impressao_da_unidade: string | null; conta_do_medx_id: string | null }>(
    'SELECT escolha_id, impressao_da_unidade, conta_do_medx_id FROM integracoes_da_clinica WHERE clinica_id = ANY($1)',
    [[A, B]],
  )
  for (const i of integ) {
    for (const v of [i.escolha_id, i.impressao_da_unidade, i.conta_do_medx_id]) if (v !== null) expect(texto).not.toContain(v)
  }
  for (const e of await q<{ escolha_id: string }>('SELECT escolha_id FROM escolhas_inativas_do_medx WHERE clinica_id = ANY($1) AND escolha_id IS NOT NULL', [[A, B]])) {
    expect(texto).not.toContain(e.escolha_id)
  }
  expect(texto).not.toContain('Clínica Vizinha')
}

describe('saíram do filtro da agenda (NG-7 b, D-L6)', () => {
  it('a lista é a proposta da rodada, item a item, sem setor nem MedX; sem jornada é 403; outra clínica não vê nem decide', async () => {
    await aTrocouDeSetor()
    const r = await pegar(FORA, 'beatriz').expect(200)
    expect(r.body.consultas).toHaveLength(2)
    expect(Object.keys(r.body.consultas[0]).sort()).toEqual(['descricao', 'dia', 'hora', 'inicio', 'pacienteNome', 'tarefaId'])
    expect(r.body.consultas.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Carla Nova', 'Dora Lima'])
    expect(r.body.consultas[0]).toMatchObject({ dia: '2026-10-25', hora: '14:00', inicio: '2026-10-25T17:00:00.000Z' })
    await semNadaQueNaoPode(r.body)
    // A mesma condição da contagem do resumo.
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foraDoFiltro: 2 } })

    // A Recepção (`jornada`) vê a mesma lista; só `config` é 403.
    expect((await pegar(FORA, 'juliana').expect(200)).body).toEqual(r.body)
    await pegar(FORA, 'gil').expect(403)
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'manter' }, 'gil').expect(403)
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'excluir' }, 'gil').expect(403)

    const deB = await pegar(FORA, 'helena').expect(200)
    expect(deB.body).toEqual({ consultas: [] })
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'manter' }, 'helena').expect(404)
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'excluir' }, 'helena').expect(404)
    expect(await posses(A)).toBe(2)
    expect(await ativos(A)).toBe(2)

    // Corpo fora do contrato é 400.
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'apagar' }, 'beatriz').expect(400)
    await decidir(`${FORA}/${r.body.consultas[0].tarefaId}`, { decisao: 'manter', setor: 1 }, 'beatriz').expect(400)
  })

  it('"manter sem agenda" libera a posse sem tocar o cartão; B cria o dele; repetir não muda nada', async () => {
    await aTrocouDeSetor()
    const carla = await cartaoDoPaciente(A, 'Carla Nova')
    const r = await decidir(`${FORA}/${carla.id}`, { decisao: 'manter' }, 'beatriz').expect(200)
    expect(r.body).toEqual({ tarefaId: carla.id, decisao: 'manter' })
    // Na hora: a posse da Carla sai, a da Dora fica.
    expect(await posses(A)).toBe(1)
    // O cartão está como estava.
    expect(await cartaoDoPaciente(A, 'Carla Nova')).toEqual(carla)
    expect(
      await q('SELECT mantido_sem_agenda_por FROM compromissos_externos WHERE tarefa_id = $1', [carla.id]),
    ).toEqual([{ mantido_sem_agenda_por: c.pessoas['beatriz'] }])

    // Reentrante.
    await decidir(`${FORA}/${carla.id}`, { decisao: 'manter' }, 'beatriz').expect(200)
    // Já decidida: excluir por aqui não é mais a proposta.
    await decidir(`${FORA}/${carla.id}`, { decisao: 'excluir' }, 'beatriz').expect(404)

    const lista = await pegar(FORA, 'beatriz').expect(200)
    expect(lista.body.consultas.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Dora Lima'])
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foraDoFiltro: 1, criados: 0 } })
    expect(await posses(A)).toBe(1)
    // B, que lê o setor antigo de A, cria o cartão da Carla — e só o dela.
    expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 1, deOutraClinica: 1 } })
    expect(await ativos(A)).toBe(2)
  })

  it('excluir passa pelo caminho de sempre (soft delete, trilha), libera a posse, e a agenda não recria em três leituras', async () => {
    await aTrocouDeSetor()
    const carla = await cartaoDoPaciente(A, 'Carla Nova')
    await decidir(`${FORA}/${carla.id}`, { decisao: 'excluir' }, 'beatriz').expect(200, { tarefaId: carla.id, decisao: 'excluir' })
    expect((await cartaoDoPaciente(A, 'Carla Nova')).excluida_em).not.toBeNull()
    expect(await posses(A)).toBe(1)
    expect(
      await contar(
        `SELECT count(*)::text AS n FROM auditoria WHERE clinica_id = $1 AND entidade = 'tarefas' AND entidade_id = $2::text AND ator_id = $3`,
        [A, carla.id, c.pessoas['beatriz']],
      ),
    ).toBeGreaterThan(0)
    // Reentrante.
    await decidir(`${FORA}/${carla.id}`, { decisao: 'excluir' }, 'beatriz').expect(200)

    // A volta a ler o setor antigo e B o dela: a consulta volta à lista do MedX, e nada é recriado.
    await trocarSetor(B, SETOR_B)
    await c.migrate.query('DELETE FROM posse_de_agendamento_externo WHERE clinica_id = $1', [B])
    await trocarSetor(A, SETOR_A)
    const tarefas = await tarefasDe(A)
    for (let i = 0; i < 3; i++) expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0 } })
    expect(await tarefasDe(A)).toBe(tarefas)
    expect((await cartaoDoPaciente(A, 'Carla Nova')).excluida_em).not.toBeNull()
  })

  it('mantida sem agenda e de volta ao filtro: a posse volta, a decisão se apaga, e a consulta segue a agenda de novo', async () => {
    await aTrocouDeSetor()
    const carla = await cartaoDoPaciente(A, 'Carla Nova')
    await decidir(`${FORA}/${carla.id}`, { decisao: 'manter' }, 'beatriz').expect(200)
    // B não chegou a ler de novo; A volta ao setor antigo.
    await trocarSetor(B, SETOR_B)
    await c.migrate.query('DELETE FROM posse_de_agendamento_externo WHERE clinica_id = $1', [B])
    await trocarSetor(A, SETOR_A)
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, foraDoFiltro: 0 } })
    expect(await posses(A)).toBe(2)
    expect(
      await q('SELECT fora_do_filtro_em, mantido_sem_agenda_em, mantido_sem_agenda_por FROM compromissos_externos WHERE tarefa_id = $1', [carla.id]),
    ).toEqual([{ fora_do_filtro_em: null, mantido_sem_agenda_em: null, mantido_sem_agenda_por: null }])
  })

  it('a exclusão de sempre vale aqui: a Recepção, sem ser quem solicitou nem ter tarefas.equipe, é 403 e nada é gravado', async () => {
    await aTrocouDeSetor()
    const carla = await cartaoDoPaciente(A, 'Carla Nova')
    await decidir(`${FORA}/${carla.id}`, { decisao: 'excluir' }, 'juliana').expect(403)
    expect((await cartaoDoPaciente(A, 'Carla Nova')).excluida_em).toBeNull()
    expect(await posses(A)).toBe(2)
    // Manter não mexe no cartão: a Recepção pode.
    await decidir(`${FORA}/${carla.id}`, { decisao: 'manter' }, 'juliana').expect(200)
    expect(await posses(A)).toBe(1)
  })
})

describe('cartões em revisão (LG-7)', () => {
  /** Os dois cartões de A vieram de uma escolha que o Operador marcou como errada. */
  async function escolhaErrada(): Promise<void> {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1002, { inicio: '2026-10-26T14:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_A })
    await rodar(A)
    const antiga = await escolhaDe(A)
    await trocarSetor(A, SETOR_NOVO)
    expect(await marcarComoErrada(A, antiga)).toBe(2)
  }

  it('a lista: só os da clínica, sem a escolha nem o setor; sem jornada é 403; outra clínica não vê nem decide', async () => {
    await escolhaErrada()
    const r = await pegar(REVISAO, 'beatriz').expect(200)
    expect(r.body.cartoes).toHaveLength(2)
    expect(Object.keys(r.body.cartoes[0]).sort()).toEqual(['descricao', 'dia', 'entrouEm', 'hora', 'pacienteNome', 'tarefaId'])
    await semNadaQueNaoPode(r.body)
    expect(JSON.stringify(r.body)).not.toContain('setor errado') // o motivo do Operador

    expect((await pegar(REVISAO, 'juliana').expect(200)).body).toEqual(r.body)
    await pegar(REVISAO, 'gil').expect(403)
    await decidir(`${REVISAO}/${r.body.cartoes[0].tarefaId}`, { decisao: 'excluir' }, 'gil').expect(403)
    await decidir(`${REVISAO}/${r.body.cartoes[0].tarefaId}`, { decisao: 'manter' }, 'gil').expect(403)
    expect((await pegar(REVISAO, 'helena').expect(200)).body).toEqual({ cartoes: [] })
    await decidir(`${REVISAO}/${r.body.cartoes[0].tarefaId}`, { decisao: 'excluir' }, 'helena').expect(404)
    expect(await q('SELECT decisao FROM cartoes_em_revisao_do_medx WHERE clinica_id = $1', [A])).toEqual([
      { decisao: null },
      { decisao: null },
    ])
  })

  it('excluir: soft delete pelo caminho de sempre, decisão com quem e quando, uma vez só; resolve também a proposta do filtro; não recria', async () => {
    await escolhaErrada()
    const carla = await cartaoDoPaciente(A, 'Carla Nova')
    const r = await decidir(`${REVISAO}/${carla.id}`, { decisao: 'excluir' }, 'beatriz').expect(200)
    expect(r.body).toEqual({ tarefaId: carla.id, decisao: 'excluir', decididaEm: AGORA.toISOString() })
    expect((await cartaoDoPaciente(A, 'Carla Nova')).excluida_em).not.toBeNull()
    expect(
      await q('SELECT decisao, decidida_por FROM cartoes_em_revisao_do_medx WHERE tarefa_id = $1', [carla.id]),
    ).toEqual([{ decisao: 'excluir', decidida_por: c.pessoas['beatriz'] }])
    // Reentrante com a mesma decisão; a outra é 409.
    expect((await decidir(`${REVISAO}/${carla.id}`, { decisao: 'excluir' }, 'beatriz').expect(200)).body).toEqual(r.body)
    await decidir(`${REVISAO}/${carla.id}`, { decisao: 'manter' }, 'beatriz').expect(409)

    expect((await pegar(REVISAO, 'beatriz')).body.cartoes.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Dora Lima'])
    expect((await pegar(FORA, 'beatriz')).body.consultas.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Dora Lima'])

    // A volta ao setor antigo: nada é recriado, em três leituras.
    await trocarSetor(A, SETOR_A)
    const tarefas = await tarefasDe(A)
    for (let i = 0; i < 3; i++) expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0 } })
    expect(await tarefasDe(A)).toBe(tarefas)
  })

  it('manter (pela Recepção): o cartão fica como está, sai das duas listas e a posse é liberada', async () => {
    await escolhaErrada()
    const dora = await cartaoDoPaciente(A, 'Dora Lima')
    const antes = await posses(A)
    await decidir(`${REVISAO}/${dora.id}`, { decisao: 'manter' }, 'juliana').expect(200)
    expect(await cartaoDoPaciente(A, 'Dora Lima')).toEqual(dora)
    expect(
      await q('SELECT decisao, decidida_por FROM cartoes_em_revisao_do_medx WHERE tarefa_id = $1', [dora.id]),
    ).toEqual([{ decisao: 'manter', decidida_por: c.pessoas['juliana'] }])
    expect((await pegar(REVISAO, 'beatriz')).body.cartoes.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Carla Nova'])
    expect((await pegar(FORA, 'beatriz')).body.consultas.map((x: { pacienteNome: string }) => x.pacienteNome)).toEqual(['Carla Nova'])
    expect(await posses(A)).toBe(antes - 1)
  })

  it('a decisão é final no banco, e o balcão não lê a escolha nem insere na revisão', async () => {
    await escolhaErrada()
    const dora = await cartaoDoPaciente(A, 'Dora Lima')
    await decidir(`${REVISAO}/${dora.id}`, { decisao: 'manter' }, 'beatriz').expect(200)
    await expect(
      c.migrate.query(`UPDATE cartoes_em_revisao_do_medx SET decisao = 'excluir' WHERE tarefa_id = $1`, [dora.id]),
    ).rejects.toMatchObject({ constraint: 'decisao_da_revisao_final' })

    const app = new pg.Client({ connectionString: URL_APP })
    await app.connect()
    try {
      await expect(app.query('SELECT escolha_id FROM cartoes_em_revisao_do_medx')).rejects.toMatchObject({ code: '42501' })
      await expect(app.query('SELECT motivo FROM escolhas_erradas_do_medx')).rejects.toMatchObject({ code: '42501' })
      await expect(app.query('DELETE FROM cartoes_em_revisao_do_medx')).rejects.toMatchObject({ code: '42501' })
      // Sem clínica fixada, a RLS não devolve nada.
      expect((await app.query('SELECT tarefa_id FROM cartoes_em_revisao_do_medx')).rows).toEqual([])
    } finally {
      await app.end()
    }
  })
})

describe('"Conferir esta consulta" (R8, LG-8) já chega ao balcão pelo caminho normal', () => {
  it('a tarefa aparece em GET /v1/tarefas de quem responde pela agenda, sem paciente e sem o porquê', async () => {
    // Carla vira paciente pela agenda, pede para sair e é anonimizada; a clínica troca de conta.
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    await rodar(A)
    const carla = (await q<{ id: string }>(`SELECT id FROM pacientes WHERE clinica_id = $1 AND nome = 'Carla Nova'`, [A]))[0]!.id
    await http().delete(`/v1/pacientes/${carla}`).set('Cookie', cookies['beatriz']!).send({ razao: 'pediu-para-sair' }).expect(200)
    await c.migrate.query(`UPDATE pacientes SET nome = 'Anonimizada ' || left(id::text, 8), telefone = '' WHERE id = $1`, [carla])
    await c.migrate.query('UPDATE supressoes_de_agenda_externa SET paciente_id = NULL WHERE paciente_id = $1', [carla])
    await c.migrate.query('DELETE FROM agendas_externas WHERE clinica_id = $1', [A])
    await c.migrate.query('DELETE FROM integracoes_da_clinica WHERE clinica_id = $1', [A])
    await ligar(A, SETOR_A, c.pessoas['beatriz']!, undefined, CHAVE_DE_OUTRA_CONTA)
    medx.agenda.clear()
    // Outra conta, outro id, o mesmo nome, sem telefone: só o nome bate.
    medx.agenda.set(3001, { inicio: '2026-10-27T09:00:00', paciente: 9601, nome: 'Carla Nova', setor: SETOR_A })
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { paraConferir: 1, criados: 0 } })

    const r = await pegar('/v1/tarefas', 'beatriz').expect(200)
    const conferir = (r.body.tarefas as { descricao: string; pacienteId: string | null }[]).filter((t) =>
      t.descricao.startsWith('Conferir esta consulta'),
    )
    expect(conferir).toHaveLength(1)
    expect(conferir[0]!.pacienteId).toBeNull()
    expect(conferir[0]!.descricao).toContain('27/10/2026 09:00')
    for (const proibido of ['Carla', 'sair', 'pediu', 'supress']) expect(conferir[0]!.descricao).not.toContain(proibido)
  })
})
