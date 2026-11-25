/**
 * AS MENSAGENS DA CONTA DO MEDX (spec `medx-o-que-e-desta-clinica` R1, R2,
 * R4; SG-4). Saem só daqui para `ultimo_erro`, que o Operador e a clínica
 * veem. Nenhuma recusa diz por quê nem onde a conta está: o nome de outra
 * clínica só aparece em `contaUsadaNoGrupo`, e só para o painel do Operador,
 * com a lista que `conta_do_medx_admissivel()` devolve quando a conta é
 * admissível — nunca em `ultimo_erro`, que o balcão também lê.
 */
export const MENSAGENS_DA_CONTA_DO_MEDX = {
  // R2: toda recusa do grupo, com a mesma frase (SG-4).
  nao_pode_usar: 'Esta conta do MedX não pode ser usada nesta clínica.',
  // R1 (SG-1, SG final 2): uma conta, uma chave.
  outra_chave:
    'Esta conta do MedX já está ligada com outra chave. Use a mesma chave, ou troque a chave em todas as clínicas da conta.',
  // R1, passo 4 da troca: o teste caiu em outra conta; nada se propaga.
  outra_conta: 'Esta chave é de outra conta do MedX. Nada foi trocado nas outras clínicas.',
  // R1: impressões de duas contas não se fundem sozinhas.
  ambigua:
    'Conta do MedX ambígua: as unidades desta chave estão em duas contas já conhecidas. A Firmare precisa conferir antes de ligar.',
  // R1 e R4: a escolha não sobreviveu (unidade ou setor fora do que o teste viu).
  confira_a_escolha: 'Confira qual clínica do MedX é esta.',
  // R9 (SG R-1): o limite de testes da conta, que vale para todas as clínicas dela.
  limite: 'Muitos testes seguidos na mesma conta do MedX. Espere um minuto e teste de novo.',
  // R3 "Leitura falha fechada": a rodada não abre a chave. A pausa da troca
  // de chave (a outra clínica ainda com a chave antiga) tem frase própria; o
  // resto é a mesma frase de toda recusa do grupo.
  pausada_pela_troca: 'A leitura do MedX está pausada enquanto a chave da conta é trocada.',
  // R9 (SG R-1): o limite das rodadas da conta, que vale para todas as clínicas dela.
  limite_da_rodada: 'Muitas leituras seguidas na mesma conta do MedX. A próxima rodada tenta de novo.',
} as const

/**
 * R2, o caso admissível com outras clínicas: "Esta conta do MedX já é usada
 * em Clínica X, do mesmo grupo." `null` quando a conta está só nesta clínica.
 * Os nomes vêm de `conta_do_medx_admissivel()`, que só os devolve quando a
 * conta é admissível; a tela do Operador os mostra (T3).
 */
export function contaUsadaNoGrupo(nomes: readonly string[]): string | null {
  const limpos = nomes.map((n) => n.trim()).filter((n) => n !== '')
  if (limpos.length === 0) return null
  const lista =
    limpos.length === 1 ? limpos[0] : `${limpos.slice(0, -1).join(', ')} e ${limpos[limpos.length - 1]}`
  return `Esta conta do MedX já é usada em ${lista}, do mesmo grupo.`
}
