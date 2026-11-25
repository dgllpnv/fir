import { describe, expect, it } from 'vitest'
import { unidadeDoMedxEmTexto } from './unidade-do-medx'

describe('o selo "lido do MedX" diz a clínica do MedX e desde quando', () => {
  it('o dia sai no fuso da clínica, não em UTC', () => {
    // 02:30 UTC do dia 21 ainda é dia 20 na Bahia (UTC−3).
    const u = { nome: 'Exemplo Centro', desde: '2026-11-21T02:30:00.000Z' }
    expect(unidadeDoMedxEmTexto(u, 'America/Bahia')).toBe('Clínica do MedX: Exemplo Centro, desde 20/11/2026.')
    expect(unidadeDoMedxEmTexto(u, 'UTC')).toBe('Clínica do MedX: Exemplo Centro, desde 21/11/2026.')
  })

  it('sem nome no MedX, diz o que é', () => {
    expect(unidadeDoMedxEmTexto({ nome: null, desde: '2026-11-21T12:00:00.000Z' }, 'UTC')).toBe(
      'Clínica do MedX: a clínica escolhida no MedX, desde 21/11/2026.',
    )
  })
})
