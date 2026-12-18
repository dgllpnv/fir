import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIMITES_DE_AUTOMACAO, reiniciarDetectorDeAutomacao } from './automacao.guard'
import { atenderPedido, executarPedido } from './canal-de-desbloqueio'

const REAIS = { ...LIMITES_DE_AUTOMACAO, escritas: 30, deteccoesParaRestringirIp: 3 }

const rajada = (
  d: ReturnType<typeof reiniciarDetectorDeAutomacao>,
  pessoa: string,
  ip: string,
  t0: number,
) => {
  for (let i = 0; i <= 30; i++) d.registrar({ pessoa, ip, exclusao: false, agora: t0 + i })
}

afterEach(() => {
  reiniciarDetectorDeAutomacao()
  vi.restoreAllMocks()
})

describe('desbloqueio por linha de comando', () => {
  it('lista pessoas pausadas (início do id) e IPs restritos (mascarados), sem IP inteiro', () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    const agora = Date.now()
    rajada(d, 'clinica-1:abcdef1234567890', '189.40.12.34', agora)
    for (let k = 0; k < 3; k++) rajada(d, `clinica-2:p${k}`, '200.1.2.3', agora)

    const r = executarPedido({ nonce: 'n1', acao: 'listar' }, agora + 100)
    expect(r).toMatchObject({ nonce: 'n1', ok: true })
    const lista = 'bloqueios' in r ? r.bloqueios : []
    expect(lista).toContainEqual(
      expect.objectContaining({ tipo: 'pessoa', clinica: 'clinica-1', alvo: 'abcdef12', minutosRestantes: 15 }),
    )
    expect(lista).toContainEqual(
      expect.objectContaining({ tipo: 'ip', clinica: 'clinica-2', alvo: '200.1.x.x', minutosRestantes: 60 }),
    )
    expect(JSON.stringify(r)).not.toContain('200.1.2.3')
  })

  it('libera UM pelo id, registra no log, e o segundo pedido diz que já não vale', () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    const agora = Date.now()
    rajada(d, 'clinica-1:ana', '10.0.0.1', agora)
    const logs = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const lista = executarPedido({ nonce: 'a', acao: 'listar' }, agora)
    const id = 'bloqueios' in lista ? lista.bloqueios[0]!.id : ''

    expect(executarPedido({ nonce: 'b', acao: 'liberar', id })).toEqual({ nonce: 'b', ok: true, liberados: 1 })
    expect(d.registrar({ pessoa: 'clinica-1:ana', ip: '10.0.0.1', exclusao: false, agora }).tipo).toBe('livre')
    expect(logs.mock.calls.some((x) => String(x[0]).includes('Bloqueio liberado pela linha de comando'))).toBe(true)
    expect(executarPedido({ nonce: 'c', acao: 'liberar', id })).toMatchObject({ ok: false })
  })

  it('"todos" libera tudo e diz quantos havia', () => {
    const d = reiniciarDetectorDeAutomacao(REAIS)
    rajada(d, 'c:a', '10.0.0.1', Date.now())
    rajada(d, 'c:b', '10.0.0.2', Date.now())
    expect(executarPedido({ nonce: 'x', acao: 'todos' })).toEqual({ nonce: 'x', ok: true, liberados: 2 })
    expect(executarPedido({ nonce: 'y', acao: 'listar' })).toEqual({ nonce: 'y', ok: true, bloqueios: [] })
  })

  it('pela PASTA: lê o pedido, grava a resposta com o mesmo nonce; pedido inválido é ignorado', () => {
    const pasta = mkdtempSync(join(tmpdir(), 'fir-desbloqueio-'))
    try {
      reiniciarDetectorDeAutomacao(REAIS)
      writeFileSync(join(pasta, 'pedido.json'), JSON.stringify({ nonce: 'z', acao: 'listar' }))
      atenderPedido(pasta)
      expect(JSON.parse(readFileSync(join(pasta, 'resposta.json'), 'utf8'))).toEqual({
        nonce: 'z',
        ok: true,
        bloqueios: [],
      })

      rmSync(join(pasta, 'resposta.json'))
      writeFileSync(join(pasta, 'pedido.json'), JSON.stringify({ nonce: 'w', acao: 'apagar-banco' }))
      atenderPedido(pasta)
      expect(() => readFileSync(join(pasta, 'resposta.json'))).toThrow()
    } finally {
      rmSync(pasta, { recursive: true, force: true })
    }
  })
})
