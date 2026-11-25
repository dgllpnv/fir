import type {
  AlertaDoMedx,
  CatalogoDoMedxNoPainel,
  EscolhaAnteriorDoMedx,
  EscolhaDoMedxEntrada,
  EscolhaDoMedxNoPainel,
  IntegracaoNoPainel,
} from '@fir/contracts'
import { sugerirSetor } from '@fir/domain'

/**
 * As decisões da tela "Qual clínica do MedX é esta?" e do setor da agenda,
 * separadas do JSX para serem testadas (não há Testing Library nesta árvore).
 *
 * Nada aqui é regra do servidor reimplementada: o servidor recusa a unidade
 * tomada (409), a escolha fora do instantâneo (422) e a troca sem a
 * confirmação do titular (409). A tela só evita que a pessoa chegue lá às
 * cegas — e, se chegar, mostra a mensagem que o servidor devolveu.
 */

export type UnidadeDoCatalogo = CatalogoDoMedxNoPainel['unidades'][number]
export type SetorDoCatalogo = CatalogoDoMedxNoPainel['setores'][number]

/**
 * Como uma unidade aparece na lista: bloqueada quando já é de outra clínica.
 * Do mesmo grupo, com o nome dela; fora do grupo, só "indisponível" — o nome
 * da outra clínica nunca sai do grupo (SG-4).
 */
export function opcaoDaUnidade(u: UnidadeDoCatalogo): { bloqueada: boolean; detalhe: string } {
  if (u.tomadaPor !== null) return { bloqueada: true, detalhe: `Já é da ${u.tomadaPor}` }
  if (u.indisponivel) return { bloqueada: true, detalhe: 'indisponível' }
  // A razão social só vem quando o nome não distingue duas unidades (LG R-4).
  const partes = [u.cidade, u.razaoSocial].filter((x): x is string => x !== null && x !== '')
  return { bloqueada: false, detalhe: partes.join(' · ') }
}

/**
 * O setor sugerido para a unidade marcada (função pura de `@fir/domain`).
 * Só uma sugestão: a tela pré-seleciona e diz "confira"; nada é gravado.
 */
export function setorSugerido(
  catalogo: CatalogoDoMedxNoPainel,
  unidadeId: string | null,
): SetorDoCatalogo | null {
  const u = catalogo.unidades.find((x) => x.id === unidadeId)
  return u === undefined ? null : sugerirSetor(u.nome, catalogo.setores)
}

/**
 * É TROCA (e pede a confirmação do titular) quando já havia escolha e o par
 * unidade/setor muda — inclusive tirar um deles. A primeira escolha não pede:
 * a autorização do titular a cobre (R7). Os ids chegam na forma canônica do
 * contrato (`IdDoMedx`), então comparar o texto é comparar o número.
 */
export function ehTroca(
  atual: EscolhaDoMedxNoPainel | null,
  unidadeId: string | null,
  setorId: string | null,
): boolean {
  if (atual === null) return false
  const tinha = atual.unidade !== null || atual.setor !== null
  return tinha && ((atual.unidade?.id ?? null) !== unidadeId || (atual.setor?.id ?? null) !== setorId)
}

/** O corpo do `PUT .../escolha`: a confirmação só vai na troca. */
export function corpoDaEscolha(
  atual: EscolhaDoMedxNoPainel | null,
  unidadeId: string | null,
  setorId: string | null,
  confirmacao: { confirmadaPor: string; confirmadaEm: string },
): EscolhaDoMedxEntrada {
  return {
    unidadeId,
    setorId,
    ...(ehTroca(atual, unidadeId, setorId)
      ? { confirmacaoDoTitular: { confirmadaPor: confirmacao.confirmadaPor.trim(), confirmadaEm: confirmacao.confirmadaEm } }
      : {}),
  }
}

/**
 * O que falta para ligar cada leitura, na ordem em que o servidor confere
 * (`ligar`): termo, teste verde, escolha, autorização da conta atual. `null`
 * quando nada falta. É a explicação ao lado do controle; quem recusa é o
 * servidor, com a mensagem dele.
 */
export function oQueFaltaParaLigar(
  d: IntegracaoNoPainel,
  qual: 'agenda' | 'faturamento',
): string | null {
  if (d.termo === null) return 'Registre o termo da clínica no passo 1.'
  if (d.estado !== 'ok') return 'Use Testar conexão e espere o resultado verde.'
  if (qual === 'agenda' && d.escolha?.setor == null) return 'Escolha o setor da agenda no passo 5.'
  if (qual === 'faturamento' && d.escolha?.unidade == null) return 'Escolha qual clínica do MedX é esta no passo 4.'
  if (d.autorizacaoDoTitular === null || !d.autorizacaoDoTitular.daContaAtual) {
    return 'Registre a autorização do titular da conta do MedX no passo 6.'
  }
  return null
}

/**
 * "Trocar a chave da conta" existe quando o servidor diz que há conta
 * (`temConta`, R1) e há chave guardada para trocar.
 */
export function podeTrocarChaveDaConta(d: IntegracaoNoPainel): boolean {
  return d.temConta && d.finalDaChave !== null
}

/** "X", "X e Y", "X, Y e Z". */
export function emLista(nomes: readonly string[]): string {
  if (nomes.length <= 1) return nomes.join('')
  return `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`
}

/** O número por extenso no feminino ("as três" clínicas), até dez; acima, algarismos. */
const POR_EXTENSO = ['', 'uma', 'duas', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez'] as const

/**
 * O aviso de revogação, com a frase da R7 (LG R-3): "Esta chave também é usada
 * em X e Y. Revogar no MedX desliga as três. Remover aqui desliga só esta."
 * Os nomes são os das OUTRAS clínicas da conta (`clinicasDaConta`), já
 * filtrados pelo servidor; "as três" é a lista mais esta. Sem nenhuma, a
 * chave é só desta clínica e o aviso é o simples.
 */
export function avisoDeRevogacao(clinicasDaConta: readonly string[]): string {
  if (clinicasDaConta.length === 0) {
    return 'Revogue também o token no MedX: remover aqui não revoga lá.'
  }
  const todas = clinicasDaConta.length + 1
  const quantas = POR_EXTENSO[todas] ?? String(todas)
  return `Esta chave também é usada em ${emLista(clinicasDaConta)}. Revogar no MedX desliga as ${quantas}. Remover aqui desliga só esta.`
}

/**
 * Como uma escolha anterior aparece na lista (LG-7): a clínica do MedX e o
 * setor, com o lado que ela não tinha dito por extenso.
 */
export function rotuloDaEscolhaAnterior(e: EscolhaAnteriorDoMedx): string {
  return [e.unidadeNome ?? 'sem clínica do MedX', e.setorNome ?? 'sem setor'].join(' · ')
}

/** Os alertas que ainda pedem o olho do Operador (`vistoEm` nulo), na ordem do servidor. */
export function alertasAbertos(alertas: readonly AlertaDoMedx[]): AlertaDoMedx[] {
  return alertas.filter((a) => a.vistoEm === null)
}

/** "aconteceu 3 vezes" só quando repetiu; uma vez não precisa dizer. */
export function repeticoesDoAlerta(a: AlertaDoMedx): string | null {
  return a.ocorrencias > 1 ? `aconteceu ${a.ocorrencias} vezes` : null
}
