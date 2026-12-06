import { describe, expect, it } from 'vitest'
import { EditarMetaDePessoa, LancarRealizado, SalvarMetaDePessoa } from './metas'

const FICHA = '11111111-1111-4111-8111-111111111111'

describe('SalvarMetaDePessoa — a unidade da meta manual (0126)', () => {
  it('manual sem unidade continua quantidade — o cliente antigo grava o que gravava', () => {
    const r = SalvarMetaDePessoa.parse({ fichaId: FICHA, indicador: 'manual', nome: 'Avaliações', metaEmNumero: 20 })
    expect(r.unidade).toBe('qtd')
    expect(r.observacaoDaMeta).toBeUndefined()
  })

  it('manual em reais exige `metaEmDinheiro` e recusa número', () => {
    const ok = SalvarMetaDePessoa.parse({
      fichaId: FICHA,
      indicador: 'manual',
      nome: 'Vendas de cremes',
      unidade: 'valor',
      metaEmDinheiro: '150000',
    })
    expect(ok.unidade).toBe('valor')
    expect(ok.metaEmDinheiro).toBe(150000n)

    const r = SalvarMetaDePessoa.safeParse({
      fichaId: FICHA,
      indicador: 'manual',
      nome: 'Vendas de cremes',
      unidade: 'valor',
      metaEmNumero: 1500,
    })
    expect(r.success).toBe(false)
  })

  it('manual em percentual tem o teto de 100, como os automáticos', () => {
    const base = { fichaId: FICHA, indicador: 'manual', nome: 'Conversão', unidade: 'pct' }
    expect(SalvarMetaDePessoa.safeParse({ ...base, metaEmNumero: 100 }).success).toBe(true)
    expect(SalvarMetaDePessoa.safeParse({ ...base, metaEmNumero: 101 }).success).toBe(false)
    expect(SalvarMetaDePessoa.safeParse({ ...base, metaEmDinheiro: '50' }).success).toBe(false)
  })

  it('unidade numa meta AUTOMÁTICA é recusada — a escala é do indicador', () => {
    for (const unidade of ['qtd', 'valor', 'pct']) {
      const r = SalvarMetaDePessoa.safeParse({ fichaId: FICHA, indicador: 'agendamentos', unidade, metaEmNumero: 10 })
      expect(r.success, unidade).toBe(false)
    }
    const auto = SalvarMetaDePessoa.parse({ fichaId: FICHA, indicador: 'agendamentos', metaEmNumero: 10 })
    expect(auto.unidade).toBeNull()
  })

  it('unidade fora das três é 400', () => {
    const r = SalvarMetaDePessoa.safeParse({
      fichaId: FICHA,
      indicador: 'manual',
      nome: 'X',
      unidade: 'reais',
      metaEmNumero: 1,
    })
    expect(r.success).toBe(false)
  })
})

describe('a observação / premiação', () => {
  const base = { fichaId: FICHA, indicador: 'agendamentos', metaEmNumero: 10 }

  it('até 280 caracteres, aparada; vazio vira `null` (limpar)', () => {
    expect(SalvarMetaDePessoa.parse({ ...base, observacaoDaMeta: '  Vale-presente de R$ 100  ' }).observacaoDaMeta).toBe(
      'Vale-presente de R$ 100',
    )
    expect(SalvarMetaDePessoa.parse({ ...base, observacaoDaMeta: '   ' }).observacaoDaMeta).toBeNull()
    expect(SalvarMetaDePessoa.parse({ ...base, observacaoDaMeta: null }).observacaoDaMeta).toBeNull()
    expect(SalvarMetaDePessoa.safeParse({ ...base, observacaoDaMeta: 'x'.repeat(280) }).success).toBe(true)
    expect(SalvarMetaDePessoa.safeParse({ ...base, observacaoDaMeta: 'x'.repeat(281) }).success).toBe(false)
  })

  it('na edição, AUSENTE é "não mexer" — diferente de `null`', () => {
    const sem = EditarMetaDePessoa.parse({ indicador: 'agendamentos', metaEmNumero: 10 })
    expect(sem.observacaoDaMeta).toBeUndefined()
    const limpa = EditarMetaDePessoa.parse({ indicador: 'agendamentos', metaEmNumero: 10, observacaoDaMeta: null })
    expect(limpa.observacaoDaMeta).toBeNull()
  })
})

describe('LancarRealizado — exatamente um campo, na escala da meta', () => {
  it('número, dinheiro, ou `null` para limpar — um só', () => {
    expect(LancarRealizado.parse({ realizadoEmNumero: 15 })).toEqual({ realizadoEmNumero: 15 })
    expect(LancarRealizado.parse({ realizadoEmDinheiro: '120000' })).toEqual({ realizadoEmDinheiro: 120000n })
    expect(LancarRealizado.parse({ realizadoEmDinheiro: null })).toEqual({ realizadoEmDinheiro: null })
    expect(LancarRealizado.parse({ realizadoEmNumero: null })).toEqual({ realizadoEmNumero: null })
  })

  it('os dois juntos, nenhum, ou dinheiro negativo são recusados', () => {
    expect(LancarRealizado.safeParse({}).success).toBe(false)
    expect(LancarRealizado.safeParse({ realizadoEmNumero: 1, realizadoEmDinheiro: '1' }).success).toBe(false)
    expect(LancarRealizado.safeParse({ realizadoEmDinheiro: '-1' }).success).toBe(false)
  })
})

describe('kpiId — a ação da equipe (0127)', () => {
  const KPI = '33333333-3333-4333-8333-333333333333'
  it('ausente não mexe, `null` desliga, uuid liga; outra coisa é recusada', () => {
    const base = { indicador: 'manual', nome: 'Oferecer o retorno', metaEmNumero: 10 }
    expect(EditarMetaDePessoa.parse(base).kpiId).toBeUndefined()
    expect(EditarMetaDePessoa.parse({ ...base, kpiId: null }).kpiId).toBeNull()
    expect(SalvarMetaDePessoa.parse({ ...base, fichaId: FICHA, kpiId: KPI }).kpiId).toBe(KPI)
    expect(SalvarMetaDePessoa.safeParse({ ...base, fichaId: FICHA, kpiId: 'ticket' }).success).toBe(false)
  })
})
