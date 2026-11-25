import { describe, expect, it } from 'vitest'
import { RitmoDaContaDoMedx } from './ritmo-da-conta'

/**
 * O ritmo das rodadas por conta do MedX (SG R-1), com relógio e espera
 * falsos: escalonar é esperar o resto do espaço; limitar é não falar com o MedX.
 */
function relogio() {
  const r = {
    t: 1_000_000,
    esperas: [] as number[],
    agora: () => r.t,
    esperar: async (ms: number) => {
      r.esperas.push(ms)
      r.t += ms
    },
  }
  return r
}

describe('RitmoDaContaDoMedx', () => {
  it('escalona: a segunda rodada da MESMA conta espera o resto do espaço; outra conta não espera', async () => {
    const r = relogio()
    const ritmo = new RitmoDaContaDoMedx({ espacoMs: 10_000, porMinuto: 100, porHora: 100, agora: r.agora, esperar: r.esperar })
    expect(await ritmo.vez('conta-a')).toBe(true)
    r.t += 4_000
    expect(await ritmo.vez('conta-b')).toBe(true)
    expect(r.esperas).toEqual([])
    expect(await ritmo.vez('conta-a')).toBe(true)
    expect(r.esperas).toEqual([6_000])
  })

  it('limita por conta: acima do teto por minuto, não é a vez; a outra conta continua', async () => {
    const r = relogio()
    const ritmo = new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 2, porHora: 100, agora: r.agora, esperar: r.esperar })
    expect(await ritmo.vez('conta-a')).toBe(true)
    expect(await ritmo.vez('conta-a')).toBe(true)
    expect(await ritmo.vez('conta-a')).toBe(false)
    expect(await ritmo.vez('conta-b')).toBe(true)
    r.t += 61_000
    expect(await ritmo.vez('conta-a')).toBe(true)
  })

  it('limita por hora, além do minuto', async () => {
    const r = relogio()
    const ritmo = new RitmoDaContaDoMedx({ espacoMs: 0, porMinuto: 100, porHora: 3, agora: r.agora, esperar: r.esperar })
    for (let i = 0; i < 3; i++) {
      expect(await ritmo.vez('conta-a')).toBe(true)
      r.t += 61_000
    }
    expect(await ritmo.vez('conta-a')).toBe(false)
  })

  it('o padrão de produção: 10 s entre rodadas da conta, então no máximo 6 por minuto sem recusa', async () => {
    const r = relogio()
    const ritmo = new RitmoDaContaDoMedx({ agora: r.agora, esperar: r.esperar })
    for (let i = 0; i < 6; i++) expect(await ritmo.vez('conta-a')).toBe(true)
    expect(r.esperas).toEqual([10_000, 10_000, 10_000, 10_000, 10_000])
  })
})
