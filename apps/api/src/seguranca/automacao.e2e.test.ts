import { randomUUID } from 'node:crypto'
import { Logger } from '@nestjs/common'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type Cenario,
  apagar,
  desmontarCenario,
  montarCenario,
  pegar,
  postar,
} from '../tarefas/__tests__/cenario'
import { LIMITES_DE_AUTOMACAO, reiniciarDetectorDeAutomacao } from './automacao.guard'
import {
  AVISO_DE_AUTOMACAO,
  AVISO_DE_IP_RESTRITO,
  CODIGO_IP_RESTRITO,
  CODIGO_USO_AUTOMATIZADO,
} from './detector-de-automacao'

/**
 * O detector com os limites de PRODUÇÃO (o `vitest.config.ts` os sobe para o
 * resto da suíte). As escritas daqui são baratas de propósito: um POST que o
 * controlador recusaria (400) e um DELETE de tarefa que não existe (404) —
 * o guard roda antes, então elas contam igual, e nada é gravado.
 */
const REAIS = {
  ...LIMITES_DE_AUTOMACAO,
  escritas: 30,
  exclusoes: 8,
  pausaMs: 15 * 60_000,
  deteccoesParaRestringirIp: 3,
  restricaoDeIpMs: 60 * 60_000,
}

let c: Cenario
const escreverAToa = (quem: string) => postar(c, '/v1/tarefas', {}, quem)
const excluirAToa = (quem: string) => apagar(c, `/v1/tarefas/${randomUUID()}`, {}, quem)

beforeAll(async () => {
  c = await montarCenario('automacao')
})
afterAll(async () => {
  reiniciarDetectorDeAutomacao()
  await desmontarCenario(c)
})
afterEach(() => {
  reiniciarDetectorDeAutomacao()
  vi.restoreAllMocks()
})

describe('detector de uso automatizado', () => {
  it('a 31ª escrita em 30 s é 429 com o aviso, e o aviso vai para o log uma vez', async () => {
    reiniciarDetectorDeAutomacao(REAIS)
    const avisos = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    for (let i = 0; i < 30; i++) expect((await escreverAToa('juliana')).statusCode).not.toBe(429)

    const r = await escreverAToa('juliana')
    expect(r.statusCode).toBe(429)
    expect(r.body.codigo).toBe(CODIGO_USO_AUTOMATIZADO)
    expect(r.body.message).toBe(AVISO_DE_AUTOMACAO)
    expect(r.body.retryAfter).toBeGreaterThan(14 * 60)

    // Pausada: a escrita seguinte também é recusada, sem segunda linha de log.
    expect((await escreverAToa('juliana')).statusCode).toBe(429)
    const linhas = avisos.mock.calls.map((a) => String(a[0])).filter((l) => l.includes('scripts'))
    expect(linhas).toHaveLength(1)
    expect(linhas[0]).toContain(AVISO_DE_AUTOMACAO)
    expect(linhas[0]).toContain('regra=escritas')
    // Sem IP inteiro no log (regra 21).
    expect(linhas[0]).not.toMatch(/\d+\.\d+\.\d+\.\d+/)

    // Leitura segue: a tela continua aberta para mostrar o aviso.
    expect((await pegar(c, '/v1/tarefas', {}, 'juliana')).statusCode).toBe(200)
    // Outra pessoa não é afetada.
    expect((await escreverAToa('beatriz')).statusCode).not.toBe(429)
  })

  it('a 9ª exclusão em 10 s pausa', async () => {
    reiniciarDetectorDeAutomacao(REAIS)
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    for (let i = 0; i < 8; i++) expect((await excluirAToa('juliana')).statusCode).not.toBe(429)
    const r = await excluirAToa('juliana')
    expect(r.statusCode).toBe(429)
    expect(r.body.codigo).toBe(CODIGO_USO_AUTOMATIZADO)
  })

  it('com persistência (3 detecções do mesmo IP), o IP é restringido para todos', async () => {
    // Pausa de 1 ms: cada rajada é uma detecção nova, sem esperar 15 minutos.
    reiniciarDetectorDeAutomacao({ ...REAIS, pausaMs: 1 })
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    let ultima: Awaited<ReturnType<typeof escreverAToa>> | null = null
    for (let rajada = 0; rajada < 3; rajada++) {
      for (let i = 0; i < 31; i++) ultima = await escreverAToa('juliana')
      await new Promise((ok) => setTimeout(ok, 5))
    }
    expect(ultima!.statusCode).toBe(429)
    expect(ultima!.body.codigo).toBe(CODIGO_IP_RESTRITO)
    expect(ultima!.body.message).toBe(AVISO_DE_IP_RESTRITO)
    // Outra pessoa, mesmo IP (o teste sai todo do loopback): restrita também.
    const outra = await escreverAToa('beatriz')
    expect(outra.statusCode).toBe(429)
    expect(outra.body.codigo).toBe(CODIGO_IP_RESTRITO)
  })

  it('sair nunca é recusado', async () => {
    reiniciarDetectorDeAutomacao({ ...REAIS, escritas: 1 })
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    await escreverAToa('camila')
    expect((await escreverAToa('camila')).statusCode).toBe(429)
    expect((await postar(c, '/v1/sair', {}, 'camila')).statusCode).not.toBe(429)
  })
})
