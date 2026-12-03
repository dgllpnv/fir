/**
 * O CATÁLOGO FIXO de falhas do MedX (gate appsec S-8, LGPD A2).
 *
 * `ultimo_erro` (que o superadmin e a clínica veem), o log e o `failedReason`
 * do job saem SÓ daqui. Nunca o corpo da resposta, a URL com query, o objeto
 * de erro do cliente HTTP, o token nem o JWT: uma mensagem de validação do
 * MedX pode trazer o nome do paciente, e um erro do cliente HTTP carrega o
 * cabeçalho `Authorization`.
 */
export const MENSAGENS_DO_MEDX = {
  chave_invalida: 'A chave guardada não abre. Cole a chave do MedX de novo.',
  recusada: 'O MedX recusou a chave. Gere outra no MedX e cole aqui.',
  sem_permissao: 'O usuário do MedX não tem a permissão que esta leitura exige.',
  // 404: na confirmação por id (B.4) é RESPOSTA, não falha — o agendamento não existe mais.
  nao_encontrado: 'O MedX não encontrou o registro pedido.',
  limite: 'O MedX pediu para esperar (limite de chamadas). A próxima leitura tenta de novo.',
  indisponivel: 'O MedX está fora do ar ou respondeu com erro. A próxima leitura tenta de novo.',
  nao_json: 'O MedX respondeu algo que não é dado (página de manutenção?). Nada foi alterado.',
  contrato: 'O MedX respondeu num formato inesperado. Nada foi alterado.',
  tempo: 'O MedX demorou demais para responder. A próxima leitura tenta de novo.',
  redirecionou: 'O MedX tentou redirecionar a chamada. Por segurança, nada foi seguido.',
  grande_demais: 'A resposta do MedX passou do tamanho esperado. Nada foi alterado.',
  rede: 'Não foi possível conectar ao MedX.',
  // R9 (SG-5): o catálogo de unidades ou de setores passou do teto.
  catalogo_grande: 'O MedX devolveu mais de 500 unidades ou setores. Nada foi gravado.',
  // R5 (SG-7): um agendamento de outro setor na leitura filtrada prova que o
  // filtro não foi aplicado. A rodada inteira para; o log leva só a contagem.
  fora_do_filtro: 'O MedX devolveu consultas de fora do setor escolhido. Nada foi alterado.',
  // R6 (SG-7, NG-2): um lançamento sem unidade, ou de outra, na leitura
  // filtrada pela unidade escolhida. O ciclo inteiro para; o log leva só a contagem.
  fora_da_unidade: 'O MedX devolveu pagamentos de fora da clínica do MedX escolhida. Nada foi alterado.',
} as const

export type CodigoDoMedx = keyof typeof MENSAGENS_DO_MEDX

export class ErroDoMedx extends Error {
  /**
   * Só no `limite` (429): quanto o MedX pediu para esperar (`Retry-After`), em
   * milissegundos, quando ele disse. É número nosso, nunca texto de fora.
   */
  constructor(
    readonly codigo: CodigoDoMedx,
    readonly esperarMs: number | null = null,
  ) {
    super(MENSAGENS_DO_MEDX[codigo])
    this.name = 'ErroDoMedx'
  }
}
