import {
  type KeyObject,
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import { normalizarNome, telefoneDaSupressao } from '@fir/domain'

/**
 * O COFRE DAS CHAVES DE INTEGRAÇÃO (spec `integracao-medx.md` A.2, gate S-2/S-3/S-6).
 *
 * **Assimétrico, e é o ponto.** A API recebe a chave do MedX do superadmin e
 * a SELA com a chave pública; só o `worker-agenda` tem a privada e a abre.
 * Uma SQL injection no balcão mais o ambiente inteiro da API não abrem o
 * token de clínica nenhuma — com AES simétrico, a mesma variável que cifra
 * decifra, e ela estaria no processo que atende a internet.
 *
 * Forma: X25519 efêmero (uma chave nova por selagem) → HKDF-SHA256 com rótulo
 * `fir:integracoes` → AES-256-GCM. Bytes: `spki efêmera (44) | iv (12) | tag (16) | corpo`.
 *
 * AAD = `integracao:<clinica_id>:<provedor>:v<versão>`. O `clinica_id` vem do
 * CONTEXTO da leitura (`naClinica`), nunca da coluna da própria linha: o
 * selado da clínica A copiado para a linha da B não abre.
 *
 * A IMPRESSÃO (HMAC com pepper fora do banco) existe para a unicidade global
 * (S-6): a mesma chave colada em duas clínicas é recusada sem que o banco
 * guarde nada que a revele.
 */

export const VERSAO_ATUAL_DO_SELO = 1
const TAM_SPKI = 44
const TAM_IV = 12
const TAM_TAG = 16
const ROTULO = 'fir:integracoes'

// Fora de produção, um par FIXO de desenvolvimento, que nunca vale para dado real.
const PUBLICA_DE_DESENVOLVIMENTO = 'MCowBQYDK2VuAyEA0YE9LhTCKrCYsMf7kI8P+YHF22PDXbQK+V8NKbI3sSs='
const PRIVADA_DE_DESENVOLVIMENTO = 'MC4CAQAwBQYDK2VuBCIEIPjdg/GHsp9gsbS7aB5/QRwRDnmJPpBRhc9B3gIB7TR8'
export const PEPPER_DE_DESENVOLVIMENTO = 'fir-integracoes-pepper-de-desenvolvimento-nunca-em-producao'

export type ParDeChaves = { readonly publica: string; readonly privada: string }

/** Base64 de DER (spki/pkcs8). É o formato das variáveis de ambiente. */
export function gerarParDeChavesDeIntegracoes(): ParDeChaves {
  const { publicKey, privateKey } = generateKeyPairSync('x25519')
  return {
    publica: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privada: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  }
}

const publicaDe = (b64: string): KeyObject =>
  createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' })
const privadaDe = (b64: string): KeyObject =>
  createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' })

const aad = (clinicaId: string, provedor: string, versao: number): Buffer =>
  Buffer.from(`integracao:${clinicaId}:${provedor}:v${versao}`, 'utf8')

function chaveSimetrica(compartilhado: Buffer, efemera: Buffer, destinatario: Buffer, versao: number): Buffer {
  return Buffer.from(
    hkdfSync('sha256', compartilhado, Buffer.concat([efemera, destinatario]), `${ROTULO}:aes-256-gcm:v${versao}`, 32),
  )
}

function selarCom(
  publica: KeyObject,
  publicaDer: Buffer,
  clinicaId: string,
  provedor: string,
  segredo: string,
): { cifrado: Buffer; versao: number } {
  const versao = VERSAO_ATUAL_DO_SELO
  const efemera = generateKeyPairSync('x25519')
  const efemeraDer = efemera.publicKey.export({ type: 'spki', format: 'der' })
  const compartilhado = diffieHellman({ privateKey: efemera.privateKey, publicKey: publica })
  const chave = chaveSimetrica(compartilhado, efemeraDer, publicaDer, versao)
  const iv = randomBytes(TAM_IV)
  const c = createCipheriv('aes-256-gcm', chave, iv)
  c.setAAD(aad(clinicaId, provedor, versao))
  const corpo = Buffer.concat([c.update(segredo, 'utf8'), c.final()])
  return { cifrado: Buffer.concat([efemeraDer, iv, c.getAuthTag(), corpo]), versao }
}

/** Exportada para o acesso por e-mail, que deriva a chave dele do MESMO pepper. */
export function exigido(ambiente: NodeJS.ProcessEnv, nome: string, dev: string): string {
  const v = ambiente[nome]
  if (v !== undefined && v.length >= 32) return v
  if (ambiente['NODE_ENV'] === 'production') {
    throw new Error(
      `${nome} ausente ou curta. Rode infra/producao/implantar.sh, que gera o par de chaves das ` +
        'integrações uma vez e nunca o sobrescreve.',
    )
  }
  return dev
}

/** O lado da API: sela e calcula a impressão. Não tem a privada. */
export class SeloDeIntegracoes {
  private readonly publica: KeyObject
  private readonly publicaDer: Buffer
  private readonly pepper: Buffer

  constructor(opcoes: { chavePublica: string; pepper: string }) {
    this.publica = publicaDe(opcoes.chavePublica)
    this.publicaDer = this.publica.export({ type: 'spki', format: 'der' })
    this.pepper = Buffer.from(hkdfSync('sha256', opcoes.pepper, ROTULO, 'hmac-impressao:v1', 32))
  }

  static doAmbiente(ambiente: NodeJS.ProcessEnv = process.env): SeloDeIntegracoes {
    return new SeloDeIntegracoes({
      chavePublica: exigido(ambiente, 'FIR_INTEGRACOES_CHAVE_PUBLICA', PUBLICA_DE_DESENVOLVIMENTO),
      pepper: exigido(ambiente, 'FIR_INTEGRACOES_PEPPER', PEPPER_DE_DESENVOLVIMENTO),
    })
  }

  static finalDaChave(chave: string): string {
    return chave.slice(-4)
  }

  selar(clinicaId: string, provedor: string, segredo: string): { cifrado: Buffer; versao: number } {
    return selarCom(this.publica, this.publicaDer, clinicaId, provedor, segredo)
  }

  /** HMAC-SHA-256 hex, com o provedor na mensagem. Nunca reversível sem o pepper. */
  impressao(provedor: string, segredo: string): string {
    return createHmac('sha256', this.pepper).update(`${provedor}:${segredo}`).digest('hex')
  }
}

/**
 * O lado do worker: abre a chave e, para a agenda do MedX (B.0), produz os ids
 * OPACOS (HMAC) e sela a referência do agendamento. As duas chaves derivam da
 * privada por HKDF com rótulos próprios — nenhuma variável nova, e nada disso
 * existe no processo da API.
 *
 * **Trocar a privada troca os HMACs**: a agenda passaria a ver todo
 * agendamento como novo. Por isso a privada não gira sem um plano (runbook).
 */
export class AberturaDeIntegracoes {
  private readonly privada: KeyObject
  private readonly publica: KeyObject
  private readonly publicaDer: Buffer
  private readonly chaveDosIds: Buffer
  private readonly chaveDasReferencias: Buffer

  constructor(opcoes: { chavePrivada: string }) {
    this.privada = privadaDe(opcoes.chavePrivada)
    this.publica = createPublicKey(this.privada)
    this.publicaDer = this.publica.export({ type: 'spki', format: 'der' })
    const der = this.privada.export({ type: 'pkcs8', format: 'der' })
    this.chaveDosIds = Buffer.from(hkdfSync('sha256', der, ROTULO, 'ids-opacos:v1', 32))
    this.chaveDasReferencias = Buffer.from(hkdfSync('sha256', der, ROTULO, 'referencias:v1', 32))
  }

  /**
   * `h:` + HMAC-SHA-256 hex de `clínica:provedor:conta:tipo:id`. A clínica
   * entra na mensagem: o mesmo paciente do MedX em duas clínicas dá dois ids.
   * E a CONTA do MedX também (spec `medx-o-que-e-desta-clinica` R8, LG-6): o
   * id 123 de uma conta não é o 123 de outra, e a clínica que muda de conta
   * não casa o paciente novo com o vínculo antigo. "Trocar a chave da conta"
   * não muda o `conta_do_medx_id`, então os vínculos continuam valendo.
   *
   * A fórmula não volta atrás: linhas `medx` gravadas antes dela deixam de
   * casar (R11.2, conferido no deploy).
   */
  idOpaco(
    clinicaId: string,
    provedor: string,
    contaDoMedxId: string,
    tipo: 'agendamento' | 'paciente',
    id: string,
  ): string {
    return `h:${createHmac('sha256', this.chaveDosIds).update(`${clinicaId}:${provedor}:${contaDoMedxId}:${tipo}:${id}`).digest('hex')}`
  }

  /**
   * Sela a chave do MedX DE NOVO, para outra clínica da mesma conta (spec
   * `medx-o-que-e-desta-clinica` R1, SG-10): depois de um teste verde que
   * caiu na mesma conta, a chave nova vai para cada clínica dela, com o AAD
   * de cada uma (S-3). A pública é a da própria privada: o worker não precisa
   * de variável nova, e a API continua sem a privada.
   */
  selar(clinicaId: string, provedor: string, segredo: string): { cifrado: Buffer; versao: number } {
    return selarCom(this.publica, this.publicaDer, clinicaId, provedor, segredo)
  }

  /** O id do agendamento, selado para confirmar o sumiço por id (B.4). AAD com a clínica. */
  selarReferencia(clinicaId: string, provedor: string, id: string): Buffer {
    const iv = randomBytes(TAM_IV)
    const c = createCipheriv('aes-256-gcm', this.chaveDasReferencias, iv)
    c.setAAD(Buffer.from(`referencia:${clinicaId}:${provedor}`, 'utf8'))
    const corpo = Buffer.concat([c.update(id, 'utf8'), c.final()])
    return Buffer.concat([iv, c.getAuthTag(), corpo])
  }

  /** `null` quando não abre (outra clínica, outra privada, bytes adulterados). */
  abrirReferencia(clinicaId: string, provedor: string, selada: Buffer): string | null {
    if (selada.length <= TAM_IV + TAM_TAG) return null
    try {
      const d = createDecipheriv('aes-256-gcm', this.chaveDasReferencias, selada.subarray(0, TAM_IV))
      d.setAAD(Buffer.from(`referencia:${clinicaId}:${provedor}`, 'utf8'))
      d.setAuthTag(selada.subarray(TAM_IV, TAM_IV + TAM_TAG))
      return Buffer.concat([d.update(selada.subarray(TAM_IV + TAM_TAG)), d.final()]).toString('utf8')
    } catch {
      return null
    }
  }

  static doAmbiente(ambiente: NodeJS.ProcessEnv = process.env): AberturaDeIntegracoes {
    return new AberturaDeIntegracoes({
      chavePrivada: exigido(ambiente, 'FIR_INTEGRACOES_CHAVE_PRIVADA', PRIVADA_DE_DESENVOLVIMENTO),
    })
  }

  /** `null` quando não abre: outra clínica (AAD), outra chave, versão errada ou bytes adulterados. */
  abrir(clinicaId: string, provedor: string, cifrado: Buffer, versao: number): string | null {
    if (versao !== VERSAO_ATUAL_DO_SELO || cifrado.length <= TAM_SPKI + TAM_IV + TAM_TAG) return null
    try {
      const efemeraDer = cifrado.subarray(0, TAM_SPKI)
      const compartilhado = diffieHellman({
        privateKey: this.privada,
        publicKey: createPublicKey({ key: efemeraDer, format: 'der', type: 'spki' }),
      })
      const chave = chaveSimetrica(compartilhado, efemeraDer, this.publicaDer, versao)
      const d = createDecipheriv('aes-256-gcm', chave, cifrado.subarray(TAM_SPKI, TAM_SPKI + TAM_IV))
      d.setAAD(aad(clinicaId, provedor, versao))
      d.setAuthTag(cifrado.subarray(TAM_SPKI + TAM_IV, TAM_SPKI + TAM_IV + TAM_TAG))
      return Buffer.concat([d.update(cifrado.subarray(TAM_SPKI + TAM_IV + TAM_TAG)), d.final()]).toString('utf8')
    } catch {
      return null
    }
  }
}

/**
 * AS IMPRESSÕES DO MEDX POR GRUPO (spec `medx-o-que-e-desta-clinica` R1, R5,
 * R8). HMAC-SHA-256 com o pepper de fora do banco (`FIR_INTEGRACOES_PEPPER`),
 * uma chave derivada POR USO, com rótulo próprio: a impressão de um uso nunca
 * é igual à de outro, mesmo com o mesmo texto.
 *
 * Pepper, e não a privada: quem grava a supressão é a API (que não tem a
 * privada), e quem a consulta é o worker. Os dois têm o pepper. E girar a
 * privada não pode mudar a identidade da conta do MedX.
 *
 *  - **unidade** (R1): `provedor | id | dígitos do documento`. O documento só
 *    entra aqui e nunca é gravado; sem documento, a marca `-` (nunca dígito);
 *  - **agendamento** (R5): `provedor | conta | id cru`, SEM a clínica — é ela
 *    que faz o índice da posse cruzar as clínicas da conta;
 *  - **supressão** (R8): telefone na forma de `telefoneDaSupressao` e nome
 *    por `normalizarNome`. Grava a API ao desativar a pedido do titular.
 */
export class ImpressoesDeIntegracoes {
  private readonly unidade: Buffer
  private readonly agendamento: Buffer
  private readonly telefone: Buffer
  private readonly nome: Buffer

  constructor(opcoes: { pepper: string }) {
    const derivar = (uso: string) => Buffer.from(hkdfSync('sha256', opcoes.pepper, ROTULO, uso, 32))
    this.unidade = derivar('fir:integracoes:unidade:v1')
    this.agendamento = derivar('fir:integracoes:agendamento:v1')
    this.telefone = derivar('fir:supressao:telefone:v1')
    this.nome = derivar('fir:supressao:nome:v1')
  }

  static doAmbiente(ambiente: NodeJS.ProcessEnv = process.env): ImpressoesDeIntegracoes {
    return new ImpressoesDeIntegracoes({ pepper: exigido(ambiente, 'FIR_INTEGRACOES_PEPPER', PEPPER_DE_DESENVOLVIMENTO) })
  }

  /**
   * Hex de 64, como `impressoes_da_conta_do_medx.impressao_da_unidade`.
   *
   * Sem documento, entra o USUÁRIO do MedX dono da chave (ADR
   * `2026-12-03-unidade-sem-documento-do-medx`). Toda conta do MedX nasce com
   * a unidade "Geral", id 1 e sem documento: só com `id | -`, a "Geral" de
   * duas contas diferentes dava a mesma impressão, e a segunda clínica caía na
   * conta da primeira ("já está ligada com outra chave"). Uma conta tem uma
   * chave só no FIR (SG-1), logo um usuário só: dentro da conta a impressão
   * não muda; entre contas, deixa de cruzar.
   */
  daUnidade(provedor: string, unidadeId: string, documento: string | null, usuarioId: string): string {
    const digitos = (documento ?? '').replace(/\D/g, '')
    return createHmac('sha256', this.unidade)
      .update(`${provedor}|${unidadeId}|${digitos === '' ? `-|u:${usuarioId}` : digitos}`)
      .digest('hex')
  }

  /**
   * A impressão de ANTES da ADR acima para a unidade sem documento (`id | -`).
   * Só para reconhecer a escolha já gravada com ela (o Dr. Tadeu escolheu a
   * "Geral"); nunca entra no resolver da conta, nem é gravada de novo.
   */
  daUnidadeSemDocumentoAntiga(provedor: string, unidadeId: string): string {
    return createHmac('sha256', this.unidade).update(`${provedor}|${unidadeId}|-`).digest('hex')
  }

  /** `h:` + hex, como `posse_de_agendamento_externo.agendamento_hmac`. */
  doAgendamento(provedor: string, contaDoMedxId: string, agendamentoId: string): string {
    return `h:${createHmac('sha256', this.agendamento).update(`${provedor}|${contaDoMedxId}|${agendamentoId}`).digest('hex')}`
  }

  /** `null` sem DDD: oito dígitos iguais em DDDs diferentes são pessoas diferentes. */
  supressaoPorTelefone(telefone: string): string | null {
    const t = telefoneDaSupressao(telefone)
    return t === null ? null : `h:${createHmac('sha256', this.telefone).update(t).digest('hex')}`
  }

  supressaoPorNome(nome: string): string | null {
    const n = normalizarNome(nome)
    return n === '' ? null : `h:${createHmac('sha256', this.nome).update(n).digest('hex')}`
  }
}
