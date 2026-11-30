import type { LinhaIgnoradaDaCampanha, MotivoDeLinhaIgnorada } from '@fir/contracts'

/**
 * As frases das **linhas ignoradas na importação de lista** da campanha.
 *
 * A cliente via "23 ignoradas" e lia como defeito. Aqui cada motivo do
 * servidor tem três textos, para quem não é da área:
 *
 *  - `naLinha`: o que aconteceu com AQUELA linha;
 *  - `noTotal`: o mesmo, para a contagem ("12 com nome repetido na lista");
 *  - `oQueFazer`: a saída — dita uma vez por motivo, e não em cada linha.
 *
 * **O `Record` é exaustivo de propósito:** um motivo novo no contrato sem
 * frase aqui não compila. Só texto — quem decide o motivo é o servidor.
 */
type Frase = {
  readonly naLinha: (l: LinhaIgnoradaDaCampanha) => string
  readonly noTotal: readonly [singular: string, plural: string]
  readonly oQueFazer: string
}

const FRASES: Record<MotivoDeLinhaIgnorada, Frase> = {
  nome_repetido: {
    naLinha: (l) =>
      l.linhaDoPrimeiro === null
        ? 'nome repetido na lista'
        : `nome repetido na lista (já está na linha ${l.linhaDoPrimeiro})`,
    noTotal: ['com nome repetido na lista', 'com nome repetido na lista'],
    oQueFazer:
      'O sistema conta um paciente por nome, e a primeira linha de cada nome já entrou. Se forem duas pessoas diferentes, escreva o nome completo de cada uma e importe de novo.',
  },
  tarefa_ja_aberta: {
    naLinha: () => 'já tem tarefa aberta nesta campanha',
    noTotal: ['já tinha tarefa aberta nesta campanha', 'já tinham tarefa aberta nesta campanha'],
    oQueFazer: 'Não precisa fazer nada: o contato já está na lista da equipe.',
  },
  paciente_desativado: {
    naLinha: () => 'paciente desativado na clínica',
    noTotal: ['de paciente desativado na clínica', 'de pacientes desativados na clínica'],
    oQueFazer: 'Se o paciente voltou, reative o cadastro dele em Pacientes e importe de novo.',
  },
  responsavel_inativo: {
    naLinha: () => 'responsável não é uma pessoa ativa',
    noTotal: [
      'com responsável que não é uma pessoa ativa',
      'com responsável que não é uma pessoa ativa',
    ],
    oQueFazer: 'Escolha outro responsável e importe de novo.',
  },
  sem_nome: {
    naLinha: () => 'linha sem nome',
    noTotal: ['sem nome', 'sem nome'],
    oQueFazer: 'Preencha o nome do paciente e importe de novo.',
  },
}

/** A ordem em que os motivos aparecem na contagem: do mais comum na prática ao mais raro. */
const ORDEM = Object.keys(FRASES) as MotivoDeLinhaIgnorada[] // `as`: `Object.keys` devolve `string[]`, e as chaves são as do `Record` acima.

/** "Linha 14 · Maria Souza — nome repetido na lista (já está na linha 9)" */
export function textoDaLinhaIgnorada(l: LinhaIgnoradaDaCampanha): string {
  const quem = l.nome === '' ? `Linha ${l.linha}` : `Linha ${l.linha} · ${l.nome}`
  return `${quem} — ${FRASES[l.motivo].naLinha(l)}`
}

export type ContagemPorMotivo = {
  readonly motivo: MotivoDeLinhaIgnorada
  /** "12 com nome repetido na lista" */
  readonly texto: string
  readonly oQueFazer: string
}

/** Uma entrada por motivo que apareceu, com a contagem em frase e a saída. */
export function contagemPorMotivo(linhas: readonly LinhaIgnoradaDaCampanha[]): ContagemPorMotivo[] {
  return ORDEM.flatMap((motivo) => {
    const n = linhas.filter((l) => l.motivo === motivo).length
    if (n === 0) return []
    const [um, varios] = FRASES[motivo].noTotal
    return [{ motivo, texto: `${n} ${n === 1 ? um : varios}`, oQueFazer: FRASES[motivo].oQueFazer }]
  })
}
