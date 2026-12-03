import { normalizarNome } from './semelhanca'

/**
 * **Qual setor da agenda do MedX é desta clínica** (spec
 * `medx-o-que-e-desta-clinica`, "O fluxo", passo 5).
 *
 * O MedX não separa a agenda por clínica; a FIR separa pelo setor. Escolhida a
 * clínica do MedX (a unidade), a tela sugere o setor cujo nome **contém** o
 * nome da unidade, comparados sem acento, sem diferença de maiúsculas e com os
 * espaços colapsados.
 *
 * **Só sugere quando a resposta é uma.** Nenhum candidato, ou dois ou mais, e
 * não há sugestão: a pessoa escolhe. Escolher o primeiro de dois seria ler a
 * agenda de outra clínica por causa da ordem de uma lista.
 *
 * **Com a contagem do teste** (ADR `2026-12-03-contar-consultas-por-setor-no-teste`):
 * um setor que o teste contou com ZERO consultas nunca é sugerido pelo nome —
 * o nome certo num setor vazio foi o caso do Dr. Alyson. Sem candidato pelo
 * nome, sugere o setor que tem consultas, se for UM só.
 *
 * **A sugestão nunca grava sozinha.** Esta função só aponta; quem grava é o
 * Operador, conferindo, e o servidor só aceita o setor do instantâneo do
 * último teste verde.
 */
export function sugerirSetor<S extends { readonly nome: string; readonly consultasProximas?: number | null }>(
  nomeDaUnidade: string,
  setores: readonly S[],
): S | null {
  const unidade = normalizarNome(nomeDaUnidade)
  // Nome vazio "está contido" em todo setor: pelo nome, seria sugerir qualquer um.
  const peloNome =
    unidade === ''
      ? []
      : setores.filter((s) => normalizarNome(s.nome).includes(unidade) && s.consultasProximas !== 0)
  if (peloNome.length === 1) return peloNome[0]!
  if (peloNome.length > 1) return null
  const comConsultas = setores.filter((s) => (s.consultasProximas ?? 0) > 0)
  return comConsultas.length === 1 ? comConsultas[0]! : null
}

/** Por que o setor foi sugerido: pelo nome da unidade, ou por ser o único com consultas. */
export function motivoDaSugestao(nomeDaUnidade: string, setor: { readonly nome: string }): 'nome' | 'consultas' {
  const unidade = normalizarNome(nomeDaUnidade)
  return unidade !== '' && normalizarNome(setor.nome).includes(unidade) ? 'nome' : 'consultas'
}
