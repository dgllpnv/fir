import { describe, expect, it } from 'vitest'
import { CampanhaImportada, ImportarCampanha, MotivoDeLinhaIgnorada } from './campanhas'

const LINHA = {
  nome: 'Marta Alves',
  prazo: '2026-11-25',
  responsavelId: '11111111-1111-4111-8111-111111111111',
}
const lote = (linha: Record<string, unknown>) => ({ tipo: 'Recaptação', linhas: [linha] })

describe('ImportarCampanha — o número da linha da planilha', () => {
  it('é opcional: quem não manda continua aceito', () => {
    const r = ImportarCampanha.parse(lote(LINHA))
    expect(r.linhas[0]!.linha).toBeUndefined()
  })

  it('aceita a linha como a usuária a vê (inteiro a partir de 1)', () => {
    expect(ImportarCampanha.parse(lote({ ...LINHA, linha: 14 })).linhas[0]!.linha).toBe(14)
  })

  it('recusa zero, negativo, fração e texto', () => {
    for (const linha of [0, -3, 2.5, '14']) {
      expect(ImportarCampanha.safeParse(lote({ ...LINHA, linha })).success, String(linha)).toBe(false)
    }
  })
})

describe('CampanhaImportada — as linhas ignoradas', () => {
  const RESPOSTA = {
    criadas: 1,
    novosPacientes: 1,
    pacientesCompletados: 0,
    ignoradas: 2,
    linhasIgnoradas: [
      { linha: 3, nome: 'MARTA ALVES', motivo: 'nome_repetido', linhaDoPrimeiro: 2 },
      { linha: 4, nome: '', motivo: 'sem_nome', linhaDoPrimeiro: null },
    ],
  }

  it('a resposta com a lista passa, e os totais continuam onde estavam', () => {
    expect(CampanhaImportada.parse(RESPOSTA)).toEqual(RESPOSTA)
  })

  it('o motivo é enum FECHADO: os cinco, e nada fora deles', () => {
    expect(MotivoDeLinhaIgnorada.options).toEqual([
      'sem_nome',
      'responsavel_inativo',
      'nome_repetido',
      'paciente_desativado',
      'tarefa_ja_aberta',
    ])
    const fora = { ...RESPOSTA.linhasIgnoradas[0]!, motivo: 'outro' }
    expect(CampanhaImportada.safeParse({ ...RESPOSTA, linhasIgnoradas: [fora] }).success).toBe(false)
  })

  it('a linha ignorada é estrita: não carrega telefone nem outro dado do paciente', () => {
    const comTelefone = { ...RESPOSTA.linhasIgnoradas[0]!, telefone: '71999990000' }
    expect(
      CampanhaImportada.safeParse({ ...RESPOSTA, linhasIgnoradas: [comTelefone] }).success,
    ).toBe(false)
  })
})
