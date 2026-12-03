import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { BancoService } from '../banco/banco.service'
import { type ClinicaId, clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import { type Cenario, desmontarCenario, montarCenario } from '../tarefas/__tests__/cenario'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from './cofre-de-integracoes'
import { ErroDoMedx } from './medx/erros'
import { LeitorDoMedx } from './medx/leitor-do-medx'
import type { Pedido, Transporte } from './medx/transporte'
import { TesteDeConexao } from './teste-de-conexao'

/**
 * O "Testar conexão" que o worker executa (spec A.3–A.5, gate S-1, S-6, B5),
 * contra o Postgres real com o papel `fir_integracoes` e um MedX falso.
 */
const CHAVE = 'medx_chave_de_teste_0123456789abcdef'
let c: Cenario
let banco: BancoService
let clinica: ClinicaId
let outra: ClinicaId
const selo = SeloDeIntegracoes.doAmbiente()

let medx: {
  escopos: string
  usuario: unknown
  unidades: unknown[]
  setores: unknown[]
  catalogo: unknown
  falha?: ErroDoMedx
  /** Consultas por setor (id do setor → quantas); setor ausente: zero. */
  consultas?: Record<string, number>
  falhaNaContagem?: ErroDoMedx
}
const pedidos: Pedido[] = []
const transporte: Transporte = async (p) => {
  pedidos.push(p)
  if (medx.falha) throw medx.falha
  if (p.caminho === '/token') return JSON.stringify({ accessToken: 'jwt', expiresInSeconds: 900, scope: medx.escopos })
  if (p.caminho === '/agenda/usuario-atual') return JSON.stringify(medx.usuario)
  if (p.caminho === '/financas/unidades') return JSON.stringify({ unidades: medx.unidades, page: { hasMore: false } })
  if (p.caminho === '/agenda/setores') return JSON.stringify({ items: medx.setores, page: { limit: 100, hasMore: false, nextCursor: null, total: null }, meta: { requestId: 'falso', generatedAt: '2026-01-01T00:00:00-03:00' } })
  if (p.caminho === '/agenda/catalogos') {
    if (medx.catalogo instanceof ErroDoMedx) throw medx.catalogo
    return JSON.stringify(medx.catalogo)
  }
  if (p.caminho === '/agenda/agendamentos/detalhes') {
    if (medx.falhaNaContagem) throw medx.falhaNaContagem
    // Itens com paciente de verdade no formato: a contagem não pode guardar nada deles.
    const total = medx.consultas?.[String(p.query?.['SetorId'])] ?? 0
    const pagina = Number((p.query?.['Cursor'] ?? 'p0').slice(1))
    const fatia = Math.max(0, Math.min(100, total - pagina * 100))
    const hasMore = (pagina + 1) * 100 < total
    return JSON.stringify({
      items: Array.from({ length: fatia }, (_, i) => ({ id: pagina * 100 + i, paciente: { id: 7, nome: 'Paciente Sigilosa' }, inicio: '2026-12-04T09:00:00' })),
      page: { limit: 100, hasMore, nextCursor: hasMore ? `p${pagina + 1}` : null },
    })
  }
  throw new Error(`rota inesperada ${p.caminho}`)
}
const executor = () =>
  new TesteDeConexao(banco, AberturaDeIntegracoes.doAmbiente(), new LeitorDoMedx(transporte), ImpressoesDeIntegracoes.doAmbiente())
// A impressão da unidade é GLOBAL (R1): ids e documentos novos a cada teste,
// para nenhum teste cair na conta do MedX de outro (nem de outra rodada).
const uid = () => 1_000_000 + randomBytes(3).readUIntBE(0, 3)
const doc = () => String(randomBytes(6).readUIntBE(0, 6)).padStart(14, '0')

/** As contas do MedX que o teste criou saem junto com as integrações. */
async function limpar() {
  const contas = await c.migrate.query<{ id: string }>(
    'SELECT DISTINCT conta_do_medx_id AS id FROM integracoes_da_clinica WHERE clinica_id = ANY($1) AND conta_do_medx_id IS NOT NULL',
    [[c.clinica, c.outraClinica]],
  )
  await c.migrate.query('DELETE FROM catalogo_do_teste WHERE clinica_id = ANY($1)', [[c.clinica, c.outraClinica]])
  await c.migrate.query('DELETE FROM integracoes_da_clinica WHERE clinica_id = ANY($1)', [[c.clinica, c.outraClinica]])
  await c.migrate.query('DELETE FROM contas_do_medx WHERE id = ANY($1::uuid[])', [contas.rows.map((r) => r.id)])
}

async function gravarChave(clinicaId: ClinicaId, chave = CHAVE, seladaPara: string = clinicaId) {
  const s = selo.selar(seladaPara, 'medx', chave)
  await c.migrate.query(
    `INSERT INTO integracoes_da_clinica
       (clinica_id, provedor, segredo_cifrado, segredo_versao, final_da_chave, impressao_da_chave, verificacao,
        verificacao_pedida_em, termo_assinado_em, termo_assinado_por, termo_versao)
     VALUES ($1, 'medx', $2, $3, $4, $5, 'nao_verificada', now(), '2026-11-16', 'Dra. X', 'v1')
     ON CONFLICT (clinica_id) DO UPDATE SET segredo_cifrado = $2, segredo_versao = $3, final_da_chave = $4,
       impressao_da_chave = $5, verificacao = 'nao_verificada', usuario_externo_id = NULL, agenda_ligada = false,
       faturamento_ligado = false, verificacao_pedida_em = now()`,
    [clinicaId, s.cifrado, s.versao, chave.slice(-4), selo.impressao('medx', chave)],
  )
}
const linha = async (clinicaId: ClinicaId) =>
  (
    await c.migrate.query(
      `SELECT verificacao, usuario_externo_id, usuario_externo_nome, escopos, unidades_externas, ultimo_erro,
              agenda_ligada, catalogo_de_status, verificada_em IS NOT NULL AND verificada_em >= verificacao_pedida_em AS respondida
         FROM integracoes_da_clinica WHERE clinica_id = $1`,
      [clinicaId],
    )
  ).rows[0]

beforeAll(async () => {
  c = await montarCenario('medx-teste')
  banco = new BancoService()
  clinica = clinicaIdDeFonteConfiavel(c.clinica)
  outra = clinicaIdDeFonteConfiavel(c.outraClinica)
})
afterAll(async () => {
  await limpar()
  await banco.onModuleDestroy()
  await desmontarCenario(c)
})
beforeEach(async () => {
  await limpar()
  medx = {
    escopos: 'agenda:read contatos:details:read financas:read',
    usuario: { id: 42, nome: 'Integração FIR', conselho: 'CRM 1/BA' },
    unidades: [{ id: uid(), nome: 'Matriz', documento: doc() }],
    setores: [{ id: uid(), nome: 'Matriz' }],
    catalogo: {
      status: [
        { id: 0, nome: 'Agendado' },
        { id: 4, nome: 'Desmarcado\u202e pelo paciente' },
      ],
      tipos: [{ id: 1, nome: 'Consulta' }],
      profissionais: [{ id: 9, nome: 'Dra. Fulana' }],
    },
  }
  pedidos.length = 0
})

describe('Testar conexão, no worker', () => {
  it('verde: grava a conta, o usuário, os escopos e a unidade; só fala com token, usuário e unidades', async () => {
    await gravarChave(clinica)
    expect(await executor().executar(clinica)).toBe('ok')
    expect(await linha(clinica)).toMatchObject({
      verificacao: 'ok',
      usuario_externo_id: '42',
      usuario_externo_nome: 'Integração FIR',
      escopos: ['agenda:read', 'contatos:details:read', 'financas:read'],
      unidades_externas: 1,
      ultimo_erro: '',
      respondida: true,
    })
    expect(pedidos.map((p) => p.caminho)).toEqual([
      '/token',
      '/agenda/usuario-atual',
      '/financas/unidades',
      '/agenda/setores',
      '/agenda/catalogos',
      // A contagem do setor (ADR 2026-12-03): só o número sai daqui.
      '/agenda/agendamentos/detalhes',
    ])
    expect(pedidos[0]?.corpo).toEqual({ integrationToken: CHAVE })
  })

  it('verde: guarda só os nomes dos status do catálogo, limpos (B.8); tipos e profissionais ficam de fora', async () => {
    await gravarChave(clinica)
    expect(await executor().executar(clinica)).toBe('ok')
    expect((await linha(clinica)).catalogo_de_status).toEqual([
      { id: 0, nome: 'Agendado' },
      { id: 4, nome: 'Desmarcado pelo paciente' },
    ])
  })

  it('passo 8 vazio: o teste marca os status de desmarcação pelo nome; o que já foi escolhido nunca é trocado', async () => {
    await gravarChave(clinica)
    medx.catalogo = { status: [{ id: 0, nome: 'DESMARCADO' }, { id: 1, nome: 'Agendado' }, { id: 3, nome: 'Faltou' }, { id: 7, nome: 'Cancelado pelo paciente' }, { id: 12, nome: 'Compareceu e desistiu' }] }
    expect(await executor().executar(clinica)).toBe('ok')
    const cancelados = async () =>
      (await c.migrate.query('SELECT status_de_cancelado FROM integracoes_da_clinica WHERE clinica_id = $1', [clinica])).rows[0].status_de_cancelado
    expect(await cancelados()).toEqual([0, 7])
    await c.migrate.query('UPDATE integracoes_da_clinica SET status_de_cancelado = $2 WHERE clinica_id = $1', [clinica, [3]])
    await c.migrate.query(`UPDATE integracoes_da_clinica SET verificacao_pedida_em = now() WHERE clinica_id = $1`, [clinica])
    expect(await executor().executar(clinica)).toBe('ok')
    expect(await cancelados()).toEqual([3])
  })

  it('conta as consultas de cada setor, só o número e até 200; nada do agendamento é guardado (ADR 2026-12-03)', async () => {
    await gravarChave(clinica)
    const [vazio, cheio, pouco] = [uid(), uid(), uid()]
    medx.setores = [{ id: vazio, nome: 'FILIAL - SCC' }, { id: cheio, nome: 'Clínica' }, { id: pouco, nome: 'Estética' }]
    medx.consultas = { [cheio]: 505, [pouco]: 7 }
    expect(await executor().executar(clinica)).toBe('ok')
    const r = await c.migrate.query(
      `SELECT externo_id::text AS id, consultas_proximas AS n FROM catalogo_do_teste WHERE clinica_id = $1 AND tipo = 'setor' ORDER BY nome`,
      [clinica],
    )
    expect(r.rows).toEqual([
      { id: String(cheio), n: 200 },
      { id: String(pouco), n: 7 },
      { id: String(vazio), n: 0 },
    ])
    // O setor cheio parou no teto: 2 páginas, não 6.
    const doCheio = pedidos.filter((p) => p.caminho === '/agenda/agendamentos/detalhes' && p.query?.['SetorId'] === String(cheio))
    expect(doCheio).toHaveLength(2)
    expect(pedidos.filter((p) => p.caminho === '/agenda/agendamentos/detalhes').every((p) => p.query?.['IncluirContato'] === undefined)).toBe(true)
    const tudo = JSON.stringify((await c.migrate.query('SELECT * FROM catalogo_do_teste WHERE clinica_id = $1', [clinica])).rows)
    expect(tudo).not.toContain('Sigilosa')
  })

  it('a contagem falhou (limite do MedX): a conexão segue verde, e os setores ficam sem contagem', async () => {
    await gravarChave(clinica)
    medx.falhaNaContagem = new ErroDoMedx('limite')
    expect(await executor().executar(clinica)).toBe('ok')
    const r = await c.migrate.query(`SELECT consultas_proximas AS n FROM catalogo_do_teste WHERE clinica_id = $1 AND tipo = 'setor'`, [clinica])
    expect(r.rows).toEqual([{ n: null }])
  })

  it('o catálogo falhou: a conexão segue verde e o catálogo anterior fica', async () => {
    await gravarChave(clinica)
    await c.migrate.query(
      `UPDATE integracoes_da_clinica SET catalogo_de_status = '[{"id":3,"nome":"Cancelado"}]' WHERE clinica_id = $1`,
      [clinica],
    )
    medx.catalogo = new ErroDoMedx('indisponivel')
    expect(await executor().executar(clinica)).toBe('ok')
    expect((await linha(clinica)).catalogo_de_status).toEqual([{ id: 3, nome: 'Cancelado' }])
  })

  it('recusada não chama o catálogo', async () => {
    await gravarChave(clinica)
    medx.escopos = 'agenda:read'
    expect(await executor().executar(clinica)).toBe('recusada')
    expect(pedidos.map((p) => p.caminho)).not.toContain('/agenda/catalogos')
  })

  it('escopo a mais (escrita, prontuário) não impede: a integração só lê (ADR chave do MedX como a clínica tem)', async () => {
    await gravarChave(clinica)
    medx.escopos += ' agenda:write prontuario:summary:read lancamentos:read'
    expect(await executor().executar(clinica)).toBe('ok')
    const l = await linha(clinica)
    expect(l).toMatchObject({ verificacao: 'ok', usuario_externo_id: '42', ultimo_erro: '' })
    expect(l.escopos).toContain('agenda:write')
    // Mesmo com escrita na chave, o teste só fez leituras.
    expect(pedidos.filter((p) => p.metodo !== 'GET').map((p) => p.caminho)).toEqual(['/token'])
  })

  it('escopo que falta recusa e diz qual falta', async () => {
    await gravarChave(clinica)
    medx.escopos = 'agenda:read'
    expect(await executor().executar(clinica)).toBe('recusada')
    expect((await linha(clinica)).ultimo_erro).toMatch(/contatos:details:read/)
  })

  it('várias unidades da MESMA empresa ligam (mesmo documento, ou sem documento)', async () => {
    await gravarChave(clinica)
    const mesmo = doc()
    medx.unidades = [
      { id: -uid(), nome: 'Juazeiro', documento: `${mesmo.slice(0, 3)}.${mesmo.slice(3)}` },
      { id: -uid(), nome: 'Fortaleza', documento: mesmo },
      { id: uid(), nome: 'Geral', documento: null },
    ]
    expect(await executor().executar(clinica)).toBe('ok')
    expect(await linha(clinica)).toMatchObject({ verificacao: 'ok', unidades_externas: 3, ultimo_erro: '' })
  })

  it('unidades com documentos diferentes também ligam: a chave só enxerga a conta da própria clínica (ADR 2026-11-24)', async () => {
    await gravarChave(clinica)
    medx.unidades = [{ id: uid(), documento: doc() }, { id: uid(), documento: doc() }, { id: uid(), documento: doc() }]
    expect(await executor().executar(clinica)).toBe('ok')
    expect(await linha(clinica)).toMatchObject({ verificacao: 'ok', unidades_externas: 3, ultimo_erro: '' })
  })

  it('nenhuma unidade recusa', async () => {
    await gravarChave(clinica)
    medx.unidades = []
    expect(await executor().executar(clinica)).toBe('recusada')
    expect((await linha(clinica)).ultimo_erro).toMatch(/nenhuma unidade/)
  })

  it('o MedX recusou: mensagem do catálogo, nada do MedX', async () => {
    await gravarChave(clinica)
    medx.falha = new ErroDoMedx('recusada')
    expect(await executor().executar(clinica)).toBe('recusada')
    const l = await linha(clinica)
    expect(l.ultimo_erro).toBe('O MedX recusou a chave. Gere outra no MedX e cole aqui.')
    expect(JSON.stringify(l)).not.toContain(CHAVE)
  })

  it('o selado de outra clínica não abre: chave inválida, sem chamar o MedX', async () => {
    await gravarChave(clinica, CHAVE, c.outraClinica)
    expect(await executor().executar(clinica)).toBe('recusada')
    expect((await linha(clinica)).ultimo_erro).toMatch(/não abre/)
    expect(pedidos).toHaveLength(0)
  })

  it('o mesmo usuário do MedX em duas clínicas sem grupo comum: a R2 recusa no banco, com a mensagem única (SG-4)', async () => {
    await gravarChave(clinica)
    expect(await executor().executar(clinica)).toBe('ok')
    await gravarChave(outra)
    expect(await executor().executar(outra)).toBe('recusada')
    expect(await linha(outra)).toMatchObject({
      verificacao: 'recusada',
      usuario_externo_id: null,
      ultimo_erro: 'Esta conta do MedX não pode ser usada nesta clínica.',
    })
  })

  it('sem chave, nada acontece', async () => {
    expect(await executor().executar(clinica)).toBe('sem-chave')
    expect(pedidos).toHaveLength(0)
  })

  // O segredo passou a ser do worker na 0116 (SG-10: a propagação da chave da
  // conta), sob o gatilho da chave vigente. O termo e a autorização do
  // titular continuam do Operador; o `escolha_id`, do banco. (Desligar as
  // ligações o worker sempre pôde: o teste recusado desliga.)
  it('fir_integracoes não reescreve o termo, a autorização do titular nem o escolha_id', async () => {
    const cli = new pg.Client({ connectionString: 'postgresql://fir_integracoes:fir_local_dev@127.0.0.1:4832/fir' })
    await cli.connect()
    try {
      for (const sql of [
        `UPDATE integracoes_da_clinica SET termo_versao = 'x'`,
        `UPDATE integracoes_da_clinica SET autorizacao_conta_do_medx_id = NULL`,
        `UPDATE integracoes_da_clinica SET escolha_id = gen_random_uuid()`,
      ]) {
        await expect(cli.query(sql)).rejects.toMatchObject({ code: '42501' })
      }
    } finally {
      await cli.end()
    }
  })
})
