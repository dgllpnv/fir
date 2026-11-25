import type { Relogio } from '@fir/domain'
import { randomBytes } from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEDIDO_DE_SINCRONIZACAO } from '../../agenda/agenda-externa.service'
import type { AgendaProvider } from '../../agenda/agenda-provider'
import { SincronizacaoDaAgenda } from '../../agenda/sincronizacao'
import { BancoService } from '../../banco/banco.service'
import type { ClinicaId } from '../../banco/clinica-id'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../../banco/limpeza-de-teste'
import { AGORA, type Cenario, FUSO, montarCenario } from '../../tarefas/__tests__/cenario'
import { escolherNoMedxParaTeste } from '../__tests__/escolha-de-teste'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from '../cofre-de-integracoes'
import { AgendaDoMedx } from './agenda-do-medx'
import { ErroDoMedx, MENSAGENS_DO_MEDX } from './erros'
import { LeitorDoMedx } from './leitor-do-medx'
import { MENSAGENS_DA_CONTA_DO_MEDX } from './mensagens-da-conta'
import { RitmoDaContaDoMedx } from './ritmo-da-conta'
import type { Pedido, Transporte } from './transporte'

/**
 * A AGENDA DO MEDX POR SETOR (spec `medx-o-que-e-desta-clinica` R3 "Leitura
 * falha fechada", R5, R8; ticket T4), contra Postgres REAL e um MedX falso.
 *
 * Seams: "repositórios sobre Postgres real" e "`LeitorDoMedx` com o servidor
 * MedX falso". O caminho é o de produção: `AgendaDoMedx` lê, a conciliação
 * comum decide.
 *
 * Duas clínicas do MESMO grupo na MESMA conta do MedX: A lê o setor 501, B o
 * 502. O MedX falso guarda uma agenda só, da conta, e filtra por `SetorId` —
 * a não ser que o teste peça que ele ignore o filtro.
 *
 * AGORA = 25/10 02:00Z = 24/10 23:00 no relógio do MedX (-03:00).
 */
type Ag = {
  inicio: string
  paciente: number | null
  nome?: string
  setor: number | null
  status?: number
}

const CHAVE = 'medx_chave_por_setor_0123456789abcdef'
const CHAVE_DE_OUTRA_CONTA = 'medx_chave_de_outra_conta_0123456789ab'
const SETOR_A = 501
const SETOR_B = 502
// Nomes que a FIR nunca guarda (LG-2): se vazarem, os testes acham.
const NOME_DO_SETOR = 'Sala Secreta do Setor'
const NOME_DO_PROFISSIONAL = 'Dra. Fulana Profissional'

let c: Cenario
let banco: BancoService
let A: ClinicaId
let B: ClinicaId
let operador: string
let grupo: string
let conta: string
const contas: string[] = []
const relogio: { instante: Date } & Relogio = {
  instante: AGORA,
  agora() {
    return this.instante
  },
}

let medx: {
  agenda: Map<number, Ag>
  contatos: Map<number, { celular?: string }>
  ignorarSetor: boolean
}
const pedidos: Pedido[] = []

const setorDe = (s: number | null) => (s === null ? null : { id: s, nome: NOME_DO_SETOR })

const transporte: Transporte = async (p) => {
  pedidos.push(p)
  if (p.metodo === 'POST' && p.caminho === '/token') {
    return JSON.stringify({ accessToken: 'jwt', expiresInSeconds: 900, scope: 'agenda:read contatos:details:read financas:read' })
  }
  if (p.caminho === '/agenda/agendamentos/detalhes') {
    const de = p.query?.['Inicio'] ?? ''
    const ate = p.query?.['Fim'] ?? ''
    const setor = Number(p.query?.['SetorId'])
    const itens = [...medx.agenda.entries()]
      .filter(([, a]) => a.inicio >= de && a.inicio < ate && (medx.ignorarSetor || a.setor === setor))
      .sort(([x], [y]) => x - y)
    return JSON.stringify({
      items: itens.map(([id, a]) => ({
        id,
        inicio: a.inicio,
        paciente: a.paciente === null ? null : { id: a.paciente, nome: a.nome ?? `Paciente ${a.paciente}` },
        procedimentoId: null,
        status: { id: a.status ?? 1, nome: 'Agendado' },
        setor: setorDe(a.setor),
        profissional: { id: 9, nome: NOME_DO_PROFISSIONAL },
      })),
      page: { limit: 100, hasMore: false, nextCursor: null },
    })
  }
  const porId = /^\/agenda\/agendamentos\/(-?\d+)$/.exec(p.caminho)
  if (porId) {
    const a = medx.agenda.get(Number(porId[1]))
    if (a === undefined) throw new ErroDoMedx('nao_encontrado')
    return JSON.stringify({
      id: Number(porId[1]),
      inicio: a.inicio,
      status: { id: a.status ?? 1 },
      setor: setorDe(a.setor),
      profissional: { id: 9, nome: NOME_DO_PROFISSIONAL },
    })
  }
  const contato = /^\/contatos\/(-?\d+)$/.exec(p.caminho)
  if (contato) {
    const ct = medx.contatos.get(Number(contato[1]))
    if (ct === undefined) throw new ErroDoMedx('nao_encontrado')
    return JSON.stringify({ id: Number(contato[1]), dados: ct })
  }
  throw new Error(`rota inesperada ${p.caminho}`)
}

const abertura = AberturaDeIntegracoes.doAmbiente()
const impressoes = ImpressoesDeIntegracoes.doAmbiente()
const semRitmo = () => new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 1000, porHora: 1000 })
const novaAgenda = (ritmo = semRitmo()) => new AgendaDoMedx(banco, abertura, new LeitorDoMedx(transporte), impressoes, ritmo)
const novaSinc = (provedor: AgendaProvider = novaAgenda()) =>
  new SincronizacaoDaAgenda(banco, relogio, async () => '', provedor)
let sinc: SincronizacaoDaAgenda
const rodar = (clinica: ClinicaId) => sinc.sincronizarClinica(clinica, FUSO)

const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await c.migrate.query<T>(sql, params)).rows
const contar = async (sql: string, params: unknown[] = []) => Number((await q<{ n: string }>(sql, params))[0]!.n)

/** Cartões da JORNADA (com paciente) de uma clínica. */
const cartoes = (clinica: string) =>
  q<{ id: string; etapa: string; status: string; proximo_passo_em: string | null; historico: { nota?: string }[] }>(
    `SELECT id, etapa::text AS etapa, status::text AS status, proximo_passo_em::text AS proximo_passo_em, historico
       FROM tarefas WHERE clinica_id = $1 AND etapa IS NOT NULL ORDER BY criada_em, id`,
    [clinica],
  )
const ativos = async (clinica: string) => (await cartoes(clinica)).filter((t) => t.status === 'aberta').length
/** R10.1 (T6c): quantas vezes o Operador foi alertado da rodada abortada, no alerta aberto. */
const alertasDeRodadaAbortada = async (clinica: string): Promise<number> =>
  (
    await q<{ ocorrencias: number }>(
      `SELECT ocorrencias FROM alertas_do_medx WHERE clinica_id = $1 AND tipo = 'rodada_fora_do_filtro' AND visto_em IS NULL`,
      [clinica],
    )
  )[0]?.ocorrencias ?? 0
const posses = (clinica: string) =>
  contar('SELECT count(*)::text AS n FROM posse_de_agendamento_externo WHERE clinica_id = $1', [clinica])
const pacientes = (clinica: string) => contar('SELECT count(*)::text AS n FROM pacientes WHERE clinica_id = $1', [clinica])
const chamadas = (prefixo: string) => pedidos.filter((p) => p.caminho.startsWith(prefixo)).length
const escolhaDe = async (clinica: string) =>
  (await q<{ escolha_id: string }>('SELECT escolha_id FROM integracoes_da_clinica WHERE clinica_id = $1', [clinica]))[0]!
    .escolha_id
const trocarSetor = (clinica: string, setor: number) =>
  c.migrate.query('UPDATE integracoes_da_clinica SET setor_id = $2 WHERE clinica_id = $1', [clinica, setor])

async function ligar(clinica: ClinicaId, setor: number, contaDoMedx?: string, chave = CHAVE): Promise<string> {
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
  const responsavel = (await q<{ id: string }>('SELECT id FROM pessoas WHERE clinica_id = $1 AND ativo ORDER BY id LIMIT 1', [clinica]))[0]!.id
  await c.migrate.query(
    `INSERT INTO agendas_externas (clinica_id, provedor, url_secreta, responsavel_id) VALUES ($1, 'medx', NULL, $2)`,
    [clinica, responsavel],
  )
  return e.contaDoMedxId
}

const TABELAS = [
  'cartoes_em_revisao_do_medx',
  'ciclos_da_agenda_externa',
  'pacientes_externos',
  'compromissos_externos',
  'posse_de_agendamento_externo',
  'supressoes_de_agenda_externa',
  'agendas_externas',
  'integracoes_da_clinica',
]

beforeAll(async () => {
  c = await montarCenario('medx-setor', [{ token: PEDIDO_DE_SINCRONIZACAO, valor: { pedir: async () => undefined } }])
  banco = new BancoService()
  A = c.clinica as ClinicaId
  B = c.outraClinica as ClinicaId
  // As duas num grupo que conta para a chave (R2): só assim dividem a conta.
  const sufixo = randomBytes(4).toString('hex')
  operador = (await q<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', 'x') RETURNING id`, [`medx.setor.${sufixo}`]))[0]!.id
  grupo = (await q<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo setor ${sufixo}`]))[0]!.id
  await c.migrate.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])
  for (const clinica of [A, B]) {
    await c.migrate.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [clinica, grupo, operador])
  }
  await declararAtorSistema(c.migrate)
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
  sinc = novaSinc()
  pedidos.length = 0
  medx = { agenda: new Map(), contatos: new Map(), ignorarSetor: false }
  for (const t of TABELAS) await c.migrate.query(`DELETE FROM ${t} WHERE clinica_id = ANY($1)`, [[A, B]])
  await c.migrate.query('DELETE FROM recebimentos WHERE clinica_id = ANY($1)', [[A, B]])
  await c.migrate.query('DELETE FROM tarefas WHERE clinica_id = ANY($1) AND id <> $2', [[A, B], c.tarefaDaOutra])
  await c.migrate.query('DELETE FROM pacientes WHERE clinica_id = ANY($1) AND NOT (id = ANY($2))', [
    [A, B],
    [...Object.values(c.pacientes), c.pacienteDaOutra],
  ])
  conta = await ligar(A, SETOR_A)
  await ligar(B, SETOR_B, conta)
})

describe('só o setor escolhido, conferido no que volta (R5, SG-7)', () => {
  it('a leitura pede SetorId, nunca Setor nem IncluirContato', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    const alertasAntes = await alertasDeRodadaAbortada(A)
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 1 } })
    // A rodada que passa não alerta (R10.1).
    expect(await alertasDeRodadaAbortada(A)).toBe(alertasAntes)
    const listas = pedidos.filter((p) => p.caminho === '/agenda/agendamentos/detalhes')
    expect(listas.length).toBeGreaterThan(0)
    for (const p of listas) {
      expect(p.query?.['SetorId']).toBe(String(SETOR_A))
      expect(Object.keys(p.query ?? {})).not.toContain('Setor')
      expect(Object.keys(p.query ?? {})).not.toContain('IncluirContato')
    }
  })

  it('MedX que ignora o SetorId: a rodada aborta e nada é gravado — nem cartão, nem paciente, nem posse', async () => {
    medx.ignorarSetor = true
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1002, { inicio: '2026-10-26T10:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_B })
    const antes = await pacientes(A)
    const alertasAntes = [await alertasDeRodadaAbortada(A), await alertasDeRodadaAbortada(B)]
    const r = await rodar(A)
    expect(r).toEqual({ tipo: 'falhou', erro: MENSAGENS_DO_MEDX.fora_do_filtro })
    // R10.1: o Operador vê a rodada abortada no painel, na clínica dela e só nela.
    expect([await alertasDeRodadaAbortada(A), await alertasDeRodadaAbortada(B)]).toEqual([alertasAntes[0]! + 1, alertasAntes[1]])
    expect(await cartoes(A)).toHaveLength(0)
    expect(await pacientes(A)).toBe(antes)
    expect(await posses(A)).toBe(0)
    expect(await contar('SELECT count(*)::text AS n FROM compromissos_externos WHERE clinica_id = $1', [A])).toBe(0)
    expect(chamadas('/contatos')).toBe(0)
    // O ciclo fica como falha, com a escolha (LG-7).
    expect(await q('SELECT resultado, escolha_id FROM ciclos_da_agenda_externa WHERE clinica_id = $1', [A])).toEqual([
      { resultado: 'falhou', escolha_id: await escolhaDe(A) },
    ])
  })

  it('um item SEM setor também aborta: não prova o filtro', async () => {
    medx.ignorarSetor = true
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1002, { inicio: '2026-10-26T10:00:00', paciente: 602, nome: 'Dora Lima', setor: null })
    expect(await rodar(A)).toMatchObject({ tipo: 'falhou', erro: MENSAGENS_DO_MEDX.fora_do_filtro })
    expect(await cartoes(A)).toHaveLength(0)
  })

  it('setor.nome e profissional.nome não chegam ao cartão, ao log, ao payload da leitura nem ao banco (LG-2)', async () => {
    const logs: string[] = []
    const guardar = (...xs: unknown[]) => void logs.push(xs.map(String).join(' '))
    const espias = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    for (const e of espias) e.mockImplementation(guardar)
    try {
      medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
      medx.agenda.set(1002, { inicio: '2026-10-26T09:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_A })
      const agenda = novaAgenda()
      const leitura = await agenda.ler(A, { id: '', provedor: 'medx', urlSecreta: null, responsavelId: '', palavrasIgnorar: [] }, {
        de: new Date('2026-10-24T03:00:00Z'),
        ate: new Date('2026-12-23T03:00:00Z'),
        fuso: FUSO,
        hoje: '2026-10-24',
        agora: AGORA,
      })
      await rodar(A)
      // Uma confirmação por id que acha o agendamento noutro setor, uma que
      // não acha, e uma rodada abortada também passam pelo log.
      medx.agenda.delete(1002)
      medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_B })
      medx.agenda.set(1004, { inicio: '2026-10-28T09:00:00', paciente: 604, nome: 'Fica', setor: SETOR_A })
      expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foramParaOutraClinica: 1, desmarcados: 1 } })
      medx.ignorarSetor = true
      medx.agenda.set(1003, { inicio: '2026-10-27T09:00:00', paciente: 603, nome: 'Eva', setor: SETOR_B })
      await rodar(A)

      const banco_ = JSON.stringify([
        await q('SELECT * FROM tarefas WHERE clinica_id = $1', [A]),
        await q('SELECT * FROM compromissos_externos WHERE clinica_id = $1', [A]),
        await q('SELECT * FROM ciclos_da_agenda_externa WHERE clinica_id = $1', [A]),
        await q('SELECT ultimo_erro, ultimo_resumo FROM agendas_externas WHERE clinica_id = $1', [A]),
        // A trilha da ESCOLHA guarda o setor de propósito (R10: provar o que a
        // clínica autorizou ler); o resto da trilha, não.
        await q(`SELECT de, para FROM auditoria WHERE clinica_id = $1 AND entidade <> 'integracoes_da_clinica'`, [A]),
      ])
      for (const proibido of [NOME_DO_SETOR, NOME_DO_PROFISSIONAL]) {
        expect(JSON.stringify(leitura)).not.toContain(proibido)
        expect(logs.join('\n')).not.toContain(proibido)
        expect(banco_).not.toContain(proibido)
      }
      // O id do setor também não vai para o log nem para o banco: só a escolha.
      for (const setor of [SETOR_A, SETOR_B]) {
        expect(logs.join('\n')).not.toMatch(new RegExp(`\\b${setor}\\b`))
        expect(banco_).not.toMatch(new RegExp(`"setor[^"]*":\\s*"?${setor}\\b`))
      }
      // O alerta da rodada abortada (R10.1) existe, e é só contagem.
      expect(logs.some((l) => /\d+ agendamento\(s\) fora do setor escolhido; rodada da agenda abortada/.test(l))).toBe(true)
    } finally {
      for (const e of espias) e.mockRestore()
    }
  })
})

describe('um agendamento, uma clínica (R5, NG-7-v2)', () => {
  it('o agendamento que muda de setor no MedX sai do fluxo de A sem Recontatar, libera a posse, e B cria o cartão depois', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1009, { inicio: '2026-10-28T08:00:00', paciente: 609, nome: 'Fica em A', setor: SETOR_A })
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 2 } })
    expect(await posses(A)).toBe(2)
    // B não cria nada: o agendamento ainda é do setor de A.
    expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 0 } })

    // A paciente foi remarcada para a outra clínica do MedX.
    medx.agenda.set(1001, { inicio: '2026-10-26T15:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_B })
    pedidos.length = 0
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foramParaOutraClinica: 1, desmarcados: 0, reagendados: 0 } })
    expect(chamadas('/agenda/agendamentos/1001')).toBe(1)
    const idDaCarla = (
      await q<{ id: string }>(
        `SELECT t.id FROM tarefas t JOIN pacientes p ON p.id = t.paciente_id WHERE t.clinica_id = $1 AND p.nome = 'Carla Nova'`,
        [A],
      )
    )[0]!.id
    const carla = (await cartoes(A)).find((t) => t.id === idDaCarla)
    // Encerrado (fora do fluxo), sem Recontatar, com o motivo; não apagado (regra 27).
    expect(carla).toMatchObject({ etapa: 'encerrado', status: 'cancelada', proximo_passo_em: null })
    expect(carla!.historico.at(-1)?.nota).toBe('foi para outra clínica do MedX')
    expect(await q('SELECT excluida_em FROM tarefas WHERE id = $1', [carla!.id])).toEqual([{ excluida_em: null }])
    // A posse dele saiu na mesma transação; a do outro agendamento ficou.
    expect(await posses(A)).toBe(1)

    // No ciclo seguinte ele não é confirmado de novo.
    pedidos.length = 0
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foramParaOutraClinica: 0, desmarcados: 0 } })
    expect(chamadas('/agenda/agendamentos/1001')).toBe(0)

    // B, que lê o setor novo, cria o cartão: exatamente UM cartão ativo para a consulta.
    expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 1, deOutraClinica: 0 } })
    expect(await ativos(B)).toBe(1)
    expect((await cartoes(A)).filter((t) => t.status === 'aberta')).toHaveLength(1) // só o "Fica em A"
  })

  it('o mesmo agendamento nunca vira cartão em duas clínicas: B espera "já é de outra clínica" até A decidir', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    await rodar(A)
    // A troca de setor (o filtro mudou no FIR) e B passa a ler o setor antigo de A.
    await trocarSetor(A, 503)
    await trocarSetor(B, SETOR_A)
    const pacientesDeB = await pacientes(B)
    for (let i = 0; i < 3; i++) {
      expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, deOutraClinica: 1 } })
    }
    expect(await cartoes(B)).toHaveLength(0)
    expect(await pacientes(B)).toBe(pacientesDeB)
    expect(await ativos(A)).toBe(1)
  })
})

describe('mudou no FIR: a troca de setor (R5, NG-7 b)', () => {
  it('com 200 conhecidos fora do filtro, nenhuma confirmação por id é gasta, e um sumido real do setor novo é decidido no mesmo ciclo', async () => {
    for (let i = 0; i < 200; i++) {
      medx.agenda.set(10_000 + i, { inicio: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00`, paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    }
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 200 } })

    await trocarSetor(A, 503)
    const fora = await contar(
      `SELECT count(*)::text AS n FROM compromissos_externos WHERE clinica_id = $1 AND fora_do_filtro_motivo = 'filtro_mudou'`,
      [A],
    )
    expect(fora).toBe(200)
    // A posse fica (mesma conta, só o setor trocou): sai quando a recepção decide.
    expect(await posses(A)).toBe(200)

    medx.agenda.set(2001, { inicio: '2026-10-26T09:00:00', paciente: 701, nome: 'Nova do Setor', setor: 503 })
    medx.agenda.set(2002, { inicio: '2026-10-27T09:00:00', paciente: 702, nome: 'Outra do Setor', setor: 503 })
    pedidos.length = 0
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 2, desmarcados: 0, foraDoFiltro: 200 } })
    expect(chamadas('/agenda/agendamentos/1')).toBe(0) // nenhum dos 10000..10199

    // 2001 some do MedX: é confirmado por id (um só) e desmarcado; os 200 continuam sem custo.
    medx.agenda.delete(2001)
    pedidos.length = 0
    relogio.instante = new Date(AGORA.getTime() + 60_000)
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { desmarcados: 1, foraDoFiltro: 200 } })
    expect(pedidos.filter((p) => /^\/agenda\/agendamentos\/\d+$/.test(p.caminho)).map((p) => p.caminho)).toEqual([
      '/agenda/agendamentos/2001',
    ])
    const ciclo = await q<{ confirmacoes_por_id: number }>(
      'SELECT confirmacoes_por_id FROM ciclos_da_agenda_externa WHERE clinica_id = $1 AND em = $2',
      [A, relogio.instante],
    )
    expect(ciclo[0]!.confirmacoes_por_id).toBe(1)
    // Os cartões ficam (regra 27): os 200 fora do filtro, abertos, na proposta;
    // mais 2002 e 2001 (desmarcou, aberto em Recontatar).
    expect(await ativos(A)).toBe(202)
  })

  it('a posse sai quando a recepção decide a proposta (excluir o cartão), e só então B cria o dela', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1002, { inicio: '2026-10-26T14:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_A })
    await rodar(A)
    await trocarSetor(A, 503)
    await trocarSetor(B, SETOR_A)
    expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, deOutraClinica: 2 } })

    // A recepção de A exclui um dos cartões (decidiu); o outro continua aberto.
    const [primeiro] = await cartoes(A)
    await c.migrate.query('UPDATE tarefas SET excluida_em = now() WHERE id = $1', [primeiro!.id])
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { foraDoFiltro: 1 } })
    expect(await posses(A)).toBe(1)
    expect(await rodar(B)).toMatchObject({ tipo: 'ok', resumo: { criados: 1, deOutraClinica: 1 } })
  })

  it('apagar a escolha (sem setor, ou outra conta) libera as posses na mesma transação', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    await rodar(A)
    expect(await posses(A)).toBe(1)
    await c.migrate.query(
      'UPDATE integracoes_da_clinica SET setor_id = NULL, setor_nome = NULL, agenda_ligada = false WHERE clinica_id = $1',
      [A],
    )
    expect(await posses(A)).toBe(0)
  })

  it('a leitura de um setor que deixou de ser o da clínica não aplica nada (a troca no meio da rodada)', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    const real = novaAgenda()
    const trocaNoMeio: AgendaProvider = {
      async ler(clinica, agenda, janela) {
        const l = await real.ler(clinica, agenda, janela)
        await trocarSetor(A, 503)
        return l
      },
    }
    sinc = novaSinc(trocaNoMeio)
    expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, vistos: 0 } })
    expect(await cartoes(A)).toHaveLength(0)
    expect(await posses(A)).toBe(0)
  })
})

describe('qual escolha trouxe cada cartão (LG-7) e idempotência', () => {
  it('três leituras iguais: nada novo — nem cartão, nem compromisso, nem posse, nem trilha da posse', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.agenda.set(1002, { inicio: '2026-11-30T10:00:00', paciente: 602, nome: 'Dora Lima', setor: SETOR_A })
    const trilhaDaPosse = () =>
      contar(`SELECT count(*)::text AS n FROM auditoria WHERE clinica_id = $1 AND entidade = 'posse_de_agendamento_externo'`, [A])
    await rodar(A)
    const depoisDaPrimeira = { cartoes: (await cartoes(A)).length, posses: await posses(A), trilha: await trilhaDaPosse() }
    for (let i = 0; i < 2; i++) expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0 } })
    expect({ cartoes: (await cartoes(A)).length, posses: await posses(A), trilha: await trilhaDaPosse() }).toEqual(depoisDaPrimeira)
    expect(depoisDaPrimeira).toMatchObject({ cartoes: 2, posses: 2 })
    expect(await contar('SELECT count(*)::text AS n FROM compromissos_externos WHERE clinica_id = $1', [A])).toBe(2)

    // O compromisso e o ciclo gravam a escolha, nunca o setor.
    const escolha = await escolhaDe(A)
    expect(await q('SELECT DISTINCT escolha_id FROM compromissos_externos WHERE clinica_id = $1', [A])).toEqual([{ escolha_id: escolha }])
    expect(await q('SELECT DISTINCT escolha_id FROM ciclos_da_agenda_externa WHERE clinica_id = $1', [A])).toEqual([{ escolha_id: escolha }])
  })
})

describe('falha fechada e ritmo da conta (R3, SG R-1)', () => {
  it('rodada com a conta não admissível não abre a chave nem fala com o MedX', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    // A pausa da troca de chave: a vigente da conta passou a ser outra.
    await c.migrate.query('UPDATE contas_do_medx SET impressao_da_chave_vigente = $2 WHERE id = $1', [conta, randomBytes(32).toString('hex')])
    const abrir = vi.spyOn(abertura, 'abrir')
    try {
      expect(await rodar(A)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.pausada_pela_troca })
      expect(abrir).not.toHaveBeenCalled()
      expect(pedidos).toHaveLength(0)
      expect(await cartoes(A)).toHaveLength(0)
    } finally {
      abrir.mockRestore()
    }
  })

  it('o limite é da CONTA: a rodada de B, na mesma conta, depois do teto, não fala com o MedX', async () => {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    sinc = novaSinc(novaAgenda(new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 1, porHora: 100 })))
    expect(await rodar(A)).toMatchObject({ tipo: 'ok' })
    pedidos.length = 0
    expect(await rodar(B)).toEqual({ tipo: 'falhou', erro: MENSAGENS_DA_CONTA_DO_MEDX.limite_da_rodada })
    expect(pedidos).toHaveLength(0)
  })
})

describe('quem pediu para sair não volta por outra conta (R8, LG-8)', () => {
  /** Carla vira paciente pela agenda da conta atual, pede para sair (pela API) e é anonimizada. */
  async function carlaPediuParaSairEFoiAnonimizada(): Promise<void> {
    medx.agenda.set(1001, { inicio: '2026-10-25T14:00:00', paciente: 601, nome: 'Carla Nova', setor: SETOR_A })
    medx.contatos.set(601, { celular: '(71) 97777-1111' })
    await rodar(A)
    const carla = (await q<{ id: string }>(`SELECT id FROM pacientes WHERE clinica_id = $1 AND nome = 'Carla Nova'`, [A]))[0]!.id
    await request(c.app.getHttpServer())
      .delete(`/v1/pacientes/${carla}`)
      .set('Cookie', c.cookies['beatriz']!)
      .send({ razao: 'pediu-para-sair' })
      .expect(200)
    // A anonimização (ainda sem rota): a ficha perde nome e telefone, e a supressão fica sem o paciente.
    await c.migrate.query(`UPDATE pacientes SET nome = 'Anonimizada ' || left(id::text, 8), telefone = '' WHERE id = $1`, [carla])
    await c.migrate.query('UPDATE supressoes_de_agenda_externa SET paciente_id = NULL WHERE paciente_id = $1', [carla])
    // A clínica passa para outra conta do MedX (outra geração de ids), com o mesmo setor.
    await c.migrate.query('DELETE FROM agendas_externas WHERE clinica_id = $1', [A])
    await c.migrate.query('DELETE FROM integracoes_da_clinica WHERE clinica_id = $1', [A])
    // Outra conta tem outra chave (uma conta, uma chave: SG final 2).
    await ligar(A, SETOR_A, undefined, CHAVE_DE_OUTRA_CONTA)
    medx.agenda.clear()
    medx.contatos.clear()
  }

  it('mesmo nome e telefone, outro id: zero pacientes e zero cartões, em três leituras', async () => {
    await carlaPediuParaSairEFoiAnonimizada()
    const vinculos = () => contar('SELECT count(*)::text AS n FROM pacientes_externos WHERE clinica_id = $1', [A])
    const antes = {
      pacientes: await pacientes(A),
      tarefas: await contar('SELECT count(*)::text AS n FROM tarefas WHERE clinica_id = $1', [A]),
      vinculos: await vinculos(),
    }
    medx.agenda.set(3001, { inicio: '2026-10-27T09:00:00', paciente: 9601, nome: 'Carla Nova', setor: SETOR_A })
    medx.contatos.set(9601, { celular: '71 97777-1111' })
    for (let i = 0; i < 3; i++) {
      expect(await rodar(A)).toMatchObject({ tipo: 'ok', resumo: { criados: 0, suprimidos: 1, pacientesNovos: 0 } })
    }
    expect(await pacientes(A)).toBe(antes.pacientes)
    expect(await contar('SELECT count(*)::text AS n FROM tarefas WHERE clinica_id = $1', [A])).toBe(antes.tarefas)
    expect(await vinculos()).toBe(antes.vinculos)
  })

  it('só o nome bate: nenhum cartão nem paciente; a recepção recebe UMA "Conferir esta consulta", que não diz por quê', async () => {
    await carlaPediuParaSairEFoiAnonimizada()
    const antes = await pacientes(A)
    const cartoesAntes = (await cartoes(A)).length
    medx.agenda.set(3001, { inicio: '2026-10-27T09:00:00', paciente: 9601, nome: 'Carla Nova', setor: SETOR_A })
    // Sem contato no MedX: o telefone não vem, só o nome.
    for (let i = 0; i < 3; i++) await rodar(A)
    expect(await pacientes(A)).toBe(antes)
    expect(await cartoes(A)).toHaveLength(cartoesAntes)
    const conferir = await q<{ descricao: string; paciente_id: string | null; etapa: string | null; prazo: string }>(
      `SELECT descricao, paciente_id, etapa::text AS etapa, prazo::text AS prazo FROM tarefas
        WHERE clinica_id = $1 AND descricao LIKE 'Conferir esta consulta%'`,
      [A],
    )
    expect(conferir).toHaveLength(1)
    expect(conferir[0]).toMatchObject({ paciente_id: null, etapa: null, prazo: '2026-10-24' })
    expect(conferir[0]!.descricao).toContain('27/10/2026 09:00')
    for (const proibido of ['Carla', 'sair', 'pediu', 'supress']) expect(conferir[0]!.descricao).not.toContain(proibido)
  })
})
