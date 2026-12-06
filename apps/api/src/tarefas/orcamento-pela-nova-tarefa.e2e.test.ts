import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  AMANHA,
  type Cenario,
  desmontarCenario,
  HOJE,
  limparTarefas,
  montarCenario,
  pegar,
  postar,
  remendar,
} from './__tests__/cenario'

/**
 * "Orçamento enviado" pela Nova tarefa (ADR 2026-12-06-orcamento-pela-nova-tarefa).
 *
 * O caso de produção: a recepção criou o orçamento pela Nova tarefa, a rota
 * genérica gravou uma tarefa SEM etapa, sem valor e sem histórico, ela não
 * apareceu na Jornada, e a recepção apagou e refez pelo "Novo orçamento".
 *
 * A rota genérica agora recusa o tipo com 422 e não grava nada; o caminho é
 * `POST /v1/tarefas/orcamentos`, que leva o cartão à coluna "orcamentos".
 */
let c: Cenario

beforeAll(async () => {
  c = await montarCenario('orcamento-pela-nova-tarefa')
})
afterAll(async () => {
  await desmontarCenario(c)
})
beforeEach(async () => {
  await limparTarefas(c)
})

const corpoGenerico = (tipo: string, quando: Record<string, unknown>) => ({
  vinculo: 'paciente',
  pacienteId: c.pacientes['ana'],
  responsavelId: c.pessoas['beatriz'],
  tipo,
  quando,
})

const tarefasDaClinica = async (): Promise<number> =>
  (await c.migrate.query('SELECT 1 FROM tarefas WHERE clinica_id = $1', [c.clinica])).rowCount ?? 0

describe('POST /v1/tarefas recusa "Orçamento enviado"', () => {
  it('em qualquer modo — agendada, retroativa ou série: 422 apontando a rota, e nada gravado', async () => {
    const modos = [
      { modo: 'agendada', prazo: HOJE },
      { modo: 'retroativo', em: HOJE },
      { modo: 'serie', inicio: HOJE, freq: 'diaria', ate: AMANHA },
    ]
    for (const quando of modos) {
      const r = await postar(c, '/v1/tarefas', corpoGenerico('Orçamento enviado', quando), 'beatriz')
      expect(r.statusCode, `${quando.modo}: ${JSON.stringify(r.body)}`).toBe(422)
      expect(String(r.body.message)).toContain('/v1/tarefas/orcamentos')
    }
    expect(await tarefasDaClinica()).toBe(0)
  })

  it('os outros tipos de paciente seguem criando pela rota genérica', async () => {
    const r = await postar(
      c,
      '/v1/tarefas',
      corpoGenerico('Follow-up', { modo: 'agendada', prazo: HOJE }),
      'beatriz',
    )
    expect(r.statusCode, JSON.stringify(r.body)).toBe(201)
    expect(await tarefasDaClinica()).toBe(1)
  })
})

describe('PATCH /v1/tarefas/:id não transforma outra tarefa em "Orçamento enviado"', () => {
  it('trocar o tipo para orçamento: 422, e o tipo antigo fica', async () => {
    const r = await postar(
      c,
      '/v1/tarefas',
      corpoGenerico('Follow-up', { modo: 'agendada', prazo: HOJE }),
      'beatriz',
    )
    expect(r.statusCode, JSON.stringify(r.body)).toBe(201)
    const id = r.body.tarefa.id as string

    const e = await remendar(c, `/v1/tarefas/${id}`, { tipo: 'Orçamento enviado' }, 'beatriz')
    expect(e.statusCode, JSON.stringify(e.body)).toBe(422)
    expect(String(e.body.message)).toContain('/v1/tarefas/orcamentos')
    const t = await c.migrate.query<{ tipo: string }>('SELECT tipo FROM tarefas WHERE id = $1', [id])
    expect(t.rows[0]?.tipo).toBe('Follow-up')
  })

  it('o orçamento que já é orçamento continua editável, mesmo reenviando o tipo', async () => {
    const r = await postar(
      c,
      '/v1/tarefas/orcamentos',
      { pacienteId: c.pacientes['ana'], valor: '360000' },
      'beatriz',
    )
    expect(r.statusCode, JSON.stringify(r.body)).toBe(201)
    const id = r.body.tarefa.id as string
    const e = await remendar(
      c,
      `/v1/tarefas/${id}`,
      { tipo: 'Orçamento enviado', descricao: 'Reavaliação final' },
      'beatriz',
    )
    expect(e.statusCode, JSON.stringify(e.body)).not.toBe(422)
  })
})

describe('o caminho certo: a rota do orçamento direto', () => {
  it('cai na coluna "orcamentos" da Jornada (GET /v1/jornada)', async () => {
    const r = await postar(
      c,
      '/v1/tarefas/orcamentos',
      { pacienteId: c.pacientes['ana'], valor: '360000' },
      'beatriz',
    )
    expect(r.statusCode, JSON.stringify(r.body)).toBe(201)
    const id = r.body.tarefa.id as string

    const j = await pegar(c, '/v1/jornada', {}, 'beatriz')
    expect(j.statusCode, JSON.stringify(j.body)).toBe(200)
    const colunas = j.body.colunas as { chave: string; itens: { id: string }[] }[]
    const orcamentos = colunas.find((k) => k.chave === 'orcamentos')
    expect(orcamentos?.itens.map((i) => i.id)).toContain(id)
  })
})
