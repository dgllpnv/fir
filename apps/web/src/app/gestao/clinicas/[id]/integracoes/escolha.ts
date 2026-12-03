import type {
  AlertaDoMedx,
  CatalogoDoMedxNoPainel,
  EscolhaAnteriorDoMedx,
  EscolhaDoMedxEntrada,
  EscolhaDoMedxNoPainel,
  IntegracaoNoPainel,
} from '@fir/contracts'
import { motivoDaSugestao, sugerirSetor } from '@fir/domain'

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

/** Quantas leituras seguidas com zero consultas fazem o painel desconfiar do setor. */
export const LEITURAS_VAZIAS_PARA_ALERTA = 4

/**
 * O setor ligado não traz nada: as últimas `LEITURAS_VAZIAS_PARA_ALERTA`
 * leituras deram certo e leram zero. Foi o caso do Dr. Alyson (02/12/2026):
 * a sugestão pelo nome escolheu "FILIAL - SCC", que existe no MedX mas
 * ninguém usa, e a agenda ficou 217 rodadas lendo zero sem nenhum aviso. A
 * FIR não lê outros setores para comparar (a autorização do titular vale só
 * para o escolhido); quem confirma é a clínica, no MedX. Os ciclos chegam do
 * mais recente para o mais antigo.
 */
export function setorSemConsultas(agenda: IntegracaoNoPainel['agenda']): boolean {
  if (agenda === null || !agenda.ativa) return false
  const ultimos = agenda.ciclos.slice(0, LEITURAS_VAZIAS_PARA_ALERTA)
  return ultimos.length === LEITURAS_VAZIAS_PARA_ALERTA && ultimos.every((c) => c.resultado === 'ok' && c.agendamentosLidos === 0)
}

/**
 * O botão ao lado da frase: leva ao passo (rola até ele) e, quando o passo
 * precisa da lista do teste (trocar o setor), pede o teste antes.
 */
export type AcaoDoEstado = { rotulo: string; passo: number; testar: boolean }
export type LinhaDeEstado = { tom: 'bom' | 'alerta' | 'mau'; texto: string; acao?: AcaoDoEstado }

/** O passo citado na frase do "o que falta"; o teste, quando é ele que falta. */
function acaoDoQueFalta(falta: string | null, passoPadrao: number): AcaoDoEstado {
  if (falta !== null && /Testar conexão/.test(falta)) return { rotulo: 'Testar a conexão', passo: 3, testar: true }
  const n = Number(/passo (\d)/.exec(falta ?? '')?.[1] ?? passoPadrao)
  return { rotulo: `Ir para o passo ${n}`, passo: n, testar: false }
}

/**
 * O estado da integração em frases, no topo da tela: o que está lendo, e, do
 * que não está, o que falta e em que passo. Para não precisar abrir os oito
 * passos para descobrir por que nada chega.
 */
export function estadoDaIntegracao(d: IntegracaoNoPainel): LinhaDeEstado[] {
  if (d.provedor !== 'medx') return []
  if (d.estado === 'pedida') return [{ tom: 'alerta', texto: 'Testando a conexão com o MedX…' }]
  if (d.estado === 'recusada') {
    return [
      {
        tom: 'mau',
        texto: `O último teste de conexão falhou: ${(d.ultimoErro || 'veja o passo 3').replace(/\.$/, '')}. Use Testar conexão de novo.`,
        acao: { rotulo: 'Testar a conexão', passo: 3, testar: true },
      },
    ]
  }
  const linhas: LinhaDeEstado[] = []
  const setor = d.escolha?.setor?.nome ?? ''
  if (!d.ligadoAgenda) {
    const falta = oQueFaltaParaLigar(d, 'agenda')
    linhas.push({ tom: 'alerta', texto: `Agenda desligada. ${falta ?? 'Marque Agenda no passo 7 e salve.'}`, acao: acaoDoQueFalta(falta, 7) })
  } else if (d.agenda !== null && d.agenda.ultimoErro !== '') {
    linhas.push({ tom: 'mau', texto: `A última leitura da agenda falhou: ${d.agenda.ultimoErro}` })
  } else if (setorSemConsultas(d.agenda)) {
    linhas.push({
      tom: 'alerta',
      texto:
        `O setor ${setor} não trouxe nenhuma consulta nas últimas ${LEITURAS_VAZIAS_PARA_ALERTA} leituras. ` +
        'Confira no MedX em qual setor as consultas desta clínica são marcadas e troque no passo 5.',
      // A lista dos setores vem do teste (R9): o botão pede o teste e leva à escolha.
      acao: { rotulo: 'Trocar o setor', passo: 4, testar: true },
    })
  } else {
    const ultimo = d.agenda?.ciclos[0]
    linhas.push({
      tom: 'bom',
      texto:
        ultimo === undefined
          ? `Agenda ligada no setor ${setor}. A primeira leitura sai em até 15 minutos.`
          : `Agenda lendo o setor ${setor}: ${ultimo.agendamentosLidos} ${ultimo.agendamentosLidos === 1 ? 'consulta' : 'consultas'} na última leitura.`,
    })
  }
  if (!d.ligadoFaturamento) {
    const falta = oQueFaltaParaLigar(d, 'faturamento')
    linhas.push({
      tom: 'alerta',
      texto: `Faturamento desligado. ${falta ?? 'Marque Faturamento no passo 7 e salve.'}`,
      acao: acaoDoQueFalta(falta, 7),
    })
  } else {
    linhas.push({ tom: 'bom', texto: `Faturamento lendo ${d.escolha?.unidade?.nome ?? ''}.` })
  }
  if (d.statusDeCancelado.length === 0) {
    linhas.push({
      tom: 'alerta',
      texto: 'Nenhum status conta como cancelado (passo 8): uma consulta desmarcada no MedX não vira “Desmarcou” na FIR.',
      acao: { rotulo: 'Ir para o passo 8', passo: 8, testar: false },
    })
  }
  return linhas
}

/**
 * O setor a pré-selecionar no passo 5 quando o setor ligado está VAZIO
 * (`setorSemConsultas`): o único outro setor da conta; com mais de um, o
 * único outro que o teste contou com consultas. Fora isso, nenhum.
 */
export function setorNoLugarDoVazio(
  catalogo: CatalogoDoMedxNoPainel,
  setorVazioId: string | null,
): SetorDoCatalogo | null {
  if (setorVazioId === null) return null
  const outros = catalogo.setores.filter((s) => s.id !== setorVazioId)
  if (outros.length === 1) return outros[0]!
  const comConsultas = outros.filter((s) => (s.consultasProximas ?? 0) > 0)
  return comConsultas.length === 1 ? comConsultas[0]! : null
}

/** "200 ou mais consultas", "1 consulta", "nenhuma consulta", nos próximos 14 dias; vazio quando não contado. */
export function consultasDoSetor(s: SetorDoCatalogo): string {
  const n = s.consultasProximas
  if (n === null) return ''
  const quantas = n === 0 ? 'nenhuma consulta' : n >= 200 ? '200 ou mais consultas' : n === 1 ? '1 consulta' : `${n} consultas`
  return `${quantas} nos próximos 14 dias`
}

/**
 * O aviso do passo 5 quando o setor pode trazer a agenda de OUTRA clínica da
 * mesma conta: a conta tem mais de uma clínica do MedX e o setor escolhido não
 * tem o nome da clínica escolhida. O MedX não separa a agenda por clínica (só o
 * setor separa), então quem decide é a clínica, sabendo o que escolhe; a FIR
 * não decide por ela (spec `medx-o-que-e-desta-clinica` R5 e R7). Caso real: a
 * conta do Dr. Alyson, com duas clínicas e todas as consultas num setor só.
 */
export function avisoDoSetorDaConta(
  catalogo: CatalogoDoMedxNoPainel,
  unidadeId: string | null,
  setorId: string | null,
): string | null {
  if (catalogo.unidades.length < 2 || unidadeId === null || setorId === null) return null
  const unidade = catalogo.unidades.find((u) => u.id === unidadeId)
  const setor = catalogo.setores.find((s) => s.id === setorId)
  if (unidade === undefined || setor === undefined) return null
  if (motivoDaSugestao(unidade.nome, setor) === 'nome') return null
  const n = catalogo.unidades.length
  const nomes = catalogo.unidades.map((u) => u.nome)
  const quais = n <= 5 ? `: ${nomes.slice(0, -1).join(', ')} e ${nomes[n - 1]!}` : ''
  const contagem = consultasDoSetor(setor)
  return (
    `Esta conta do MedX tem ${n} clínicas${quais}. ` +
    `O setor ${setor.nome}${contagem === '' ? '' : ` (${contagem})`} não tem o nome desta clínica e pode guardar as consultas das outras. ` +
    'Se escolher este setor, todas as consultas marcadas nele aparecem aqui. ' +
    'Para trazer só as desta clínica, a recepção dela marca as consultas num setor só dela no MedX.'
  )
}

/** O texto da opção do setor no passo 5: o nome, a contagem do teste e a marca de vazio. */
export function rotuloDoSetor(s: SetorDoCatalogo, setorVazioId: string | null): string {
  const partes = [consultasDoSetor(s), s.id === setorVazioId ? 'vazio nas últimas leituras' : ''].filter((x) => x !== '')
  return partes.length === 0 ? s.nome : `${s.nome} (${partes.join('; ')})`
}
