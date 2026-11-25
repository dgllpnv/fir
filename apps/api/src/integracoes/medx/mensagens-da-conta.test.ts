import { describe, expect, it } from 'vitest'
import { MENSAGENS_DA_CONTA_DO_MEDX, contaUsadaNoGrupo } from './mensagens-da-conta'

describe('as mensagens da conta do MedX (R1, R2, SG-4)', () => {
  it('no mesmo grupo, nomeia as clínicas; sozinha, nada a dizer', () => {
    expect(contaUsadaNoGrupo([])).toBeNull()
    expect(contaUsadaNoGrupo(['Clínica X'])).toBe('Esta conta do MedX já é usada em Clínica X, do mesmo grupo.')
    expect(contaUsadaNoGrupo(['Clínica X', ' Clínica Y ', 'Clínica Z'])).toBe(
      'Esta conta do MedX já é usada em Clínica X, Clínica Y e Clínica Z, do mesmo grupo.',
    )
  })

  it('nenhuma recusa nomeia clínica, e todas cabem em `ultimo_erro` (300)', () => {
    for (const m of Object.values(MENSAGENS_DA_CONTA_DO_MEDX)) {
      expect(m.length).toBeLessThanOrEqual(300)
      expect(m).not.toMatch(/Clínica [A-Z]|grupo/)
    }
  })
})
