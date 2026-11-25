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
 * **A sugestão nunca grava sozinha.** Esta função só aponta; quem grava é o
 * Operador, conferindo, e o servidor só aceita o setor do instantâneo do
 * último teste verde.
 */
export function sugerirSetor<S extends { readonly nome: string }>(
  nomeDaUnidade: string,
  setores: readonly S[],
): S | null {
  const unidade = normalizarNome(nomeDaUnidade)
  // Nome vazio "está contido" em todo setor: seria sugerir qualquer um.
  if (unidade === '') return null
  const candidatos = setores.filter((s) => normalizarNome(s.nome).includes(unidade))
  return candidatos.length === 1 ? candidatos[0]! : null
}
