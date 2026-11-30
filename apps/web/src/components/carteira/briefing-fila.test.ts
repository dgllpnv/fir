import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { criarFilaDeSalvamento, ESPERA_DA_DIGITACAO_MS, type Alteracoes, type DestinoDoErro } from './briefing-fila'

/**
 * O requisito da tela do briefing é um só: nunca perder resposta digitada.
 * Estes testes cobram a fila nos casos em que isso costuma acontecer: envio
 * que falha, digitação durante o envio, e o briefing concluído por outra aba.
 */

type Envio = { corpo: Alteracoes; aoSair: boolean; resolver: () => void; rejeitar: (e: unknown) => void }

function montar(classificar: (e: unknown) => DestinoDoErro = () => 'repetir', maximoPorPedido?: number) {
  const envios: Envio[] = []
  const fila = criarFilaDeSalvamento({
    enviar: (corpo, aoSair) =>
      new Promise<void>((resolver, rejeitar) => {
        envios.push({ corpo, aoSair, resolver, rejeitar })
      }),
    classificar,
    agora: () => new Date(2026, 10, 30, 14, 5),
    ...(maximoPorPedido !== undefined ? { maximoPorPedido } : {}),
  })
  return { fila, envios }
}

const assentar = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a pausa da digitação', () => {
  it('junta as teclas num pedido só, com o último texto de cada pergunta', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { formacao: 'M' } })
    fila.registrar({ respostas: { formacao: 'Me' } })
    fila.registrar({ respostas: { formacao: 'Medicina' } })
    expect(fila.estado().tag).toBe('pendente')
    expect(fila.temNaoSalvo()).toBe(true)
    await vi.advanceTimersByTimeAsync(ESPERA_DA_DIGITACAO_MS - 1)
    expect(envios).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(envios).toHaveLength(1)
    expect(envios[0]?.corpo).toEqual({ respostas: { formacao: 'Medicina' } })
    expect(fila.estado().tag).toBe('salvando')
    envios[0]?.resolver()
    await assentar()
    expect(fila.estado()).toEqual({ tag: 'salvo', em: new Date(2026, 10, 30, 14, 5) })
    expect(fila.temNaoSalvo()).toBe(false)
  })

  it('manda só o que mudou: nenhuma chave vazia no corpo, e `null` apaga', async () => {
    const { fila, envios } = montar()
    fila.registrar({ situacoes: { turnos: 'depois' }, quem: { turnos: 'cliente' } })
    fila.registrar({ respostas: { pos: null } })
    await vi.advanceTimersByTimeAsync(ESPERA_DA_DIGITACAO_MS)
    expect(envios[0]?.corpo).toEqual({
      respostas: { pos: null },
      situacoes: { turnos: 'depois' },
      quem: { turnos: 'cliente' },
    })
  })
})

describe('salvar agora', () => {
  it('não espera a pausa, e responde `true` quando tudo foi salvo', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { turnos: 'Manhã' } })
    const fim = fila.salvarAgora()
    expect(envios).toHaveLength(1)
    envios[0]?.resolver()
    await expect(fim).resolves.toBe(true)
    // A pausa que estava marcada não manda o mesmo lote de novo.
    await vi.advanceTimersByTimeAsync(ESPERA_DA_DIGITACAO_MS * 2)
    expect(envios).toHaveLength(1)
  })

  it('sem nada a salvar, responde `true` sem pedido nenhum', async () => {
    const { fila, envios } = montar()
    await expect(fila.salvarAgora()).resolves.toBe(true)
    expect(envios).toHaveLength(0)
  })

  it('avisa quem envia quando a página está saindo de vista', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { turnos: 'Tarde' } })
    void fila.salvarAgora(true)
    expect(envios[0]?.aoSair).toBe(true)
  })
})

describe('um pedido por vez', () => {
  it('o que muda durante o envio vai num segundo pedido, depois do primeiro', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { pos: 'a' } })
    void fila.salvarAgora()
    fila.registrar({ respostas: { pos: 'ab', turnos: 'Manhã' } })
    const tudo = fila.salvarAgora()
    expect(envios).toHaveLength(1)
    envios[0]?.resolver()
    await assentar()
    expect(envios).toHaveLength(2)
    expect(envios[1]?.corpo).toEqual({ respostas: { pos: 'ab', turnos: 'Manhã' } })
    envios[1]?.resolver()
    await expect(tudo).resolves.toBe(true)
    expect(fila.temNaoSalvo()).toBe(false)
  })
})

describe('quando o envio falha', () => {
  it('guarda o lote, mostra o erro e tenta de novo sozinha', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { pos: 'Dermatologia' } })
    const fim = fila.salvarAgora()
    envios[0]?.rejeitar(new Error('sem rede'))
    await expect(fim).resolves.toBe(false)
    expect(fila.estado()).toEqual({ tag: 'erro', repetindo: true })
    expect(fila.temNaoSalvo()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(envios).toHaveLength(2)
    expect(envios[1]?.corpo).toEqual({ respostas: { pos: 'Dermatologia' } })
    envios[1]?.resolver()
    await assentar()
    expect(fila.estado().tag).toBe('salvo')
    expect(fila.temNaoSalvo()).toBe(false)
  })

  it('o que foi digitado durante o envio que falhou não é pisado pelo lote antigo', async () => {
    const { fila, envios } = montar()
    fila.registrar({ respostas: { pos: 'velho', turnos: 'Manhã' } })
    const fim = fila.salvarAgora()
    fila.registrar({ respostas: { pos: 'novo' } })
    envios[0]?.rejeitar(new Error('sem rede'))
    await fim
    const de_novo = fila.salvarAgora()
    expect(envios[1]?.corpo).toEqual({ respostas: { pos: 'novo', turnos: 'Manhã' } })
    envios[1]?.resolver()
    await expect(de_novo).resolves.toBe(true)
  })

  it('erro que repetir não resolve espera o botão, sem perder o que falta', async () => {
    const { fila, envios } = montar(() => 'parar')
    fila.registrar({ respostas: { pos: 'x' } })
    const fim = fila.salvarAgora()
    envios[0]?.rejeitar(new Error('recusado'))
    await fim
    expect(fila.estado()).toEqual({ tag: 'erro', repetindo: false })
    await vi.advanceTimersByTimeAsync(120000)
    expect(envios).toHaveLength(1)
    void fila.salvarAgora()
    expect(envios[1]?.corpo).toEqual({ respostas: { pos: 'x' } })
  })
})

describe('briefing concluído em outro lugar', () => {
  it('para de mandar, guarda o que falta e manda ao reabrir', async () => {
    const { fila, envios } = montar(() => 'concluido')
    fila.registrar({ respostas: { pos: 'x' } })
    const fim = fila.salvarAgora()
    envios[0]?.rejeitar(new Error('409'))
    await expect(fim).resolves.toBe(false)
    expect(fila.estado()).toEqual({ tag: 'concluido' })
    fila.registrar({ respostas: { turnos: 'Tarde' } })
    await vi.advanceTimersByTimeAsync(60000)
    expect(envios).toHaveLength(1)
    await expect(fila.salvarAgora()).resolves.toBe(false)
    expect(fila.temNaoSalvo()).toBe(true)

    fila.desbloquear()
    expect(envios).toHaveLength(2)
    expect(envios[1]?.corpo).toEqual({ respostas: { pos: 'x', turnos: 'Tarde' } })
  })
})

describe('o limite de perguntas por pedido', () => {
  it('fatia em pedidos seguidos e não deixa nada para trás', async () => {
    const { fila, envios } = montar(() => 'repetir', 2)
    fila.registrar({ programa: 'Gestão', respostas: { a: '1', b: '2', c: '3' }, situacoes: { d: 'na' } })
    const fim = fila.salvarAgora()
    expect(envios[0]?.corpo).toEqual({ programa: 'Gestão', respostas: { a: '1', b: '2' } })
    envios[0]?.resolver()
    await assentar()
    expect(envios[1]?.corpo).toEqual({ respostas: { c: '3' }, situacoes: { d: 'na' } })
    envios[1]?.resolver()
    await expect(fim).resolves.toBe(true)
  })
})

describe('quem assina', () => {
  it('recebe cada mudança de estado, e deixa de receber ao sair', async () => {
    const { fila, envios } = montar()
    const vistos: string[] = []
    const sair = fila.assinar((e) => vistos.push(e.tag))
    fila.registrar({ respostas: { pos: 'x' } })
    const fim = fila.salvarAgora()
    envios[0]?.resolver()
    await fim
    expect(vistos).toEqual(['pendente', 'salvando', 'salvo'])
    sair()
    fila.registrar({ respostas: { pos: 'y' } })
    expect(vistos).toHaveLength(3)
  })
})
