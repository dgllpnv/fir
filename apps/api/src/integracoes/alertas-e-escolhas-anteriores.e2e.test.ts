import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppModule } from '../app.module'
import { LimitePorOrigem } from '../autenticacao/limite-por-origem'
import { hashDeSenha } from '../autenticacao/senha'
import { BancoService } from '../banco/banco.service'
import { clinicaIdDeFonteConfiavel } from '../banco/clinica-id'
import { apagarClinicaDeTeste, apagarOperadorDeTeste, declararAtorSistema } from '../banco/limpeza-de-teste'
import { registrarCookie } from '../main'
import { AberturaDeIntegracoes, ImpressoesDeIntegracoes, SeloDeIntegracoes } from './cofre-de-integracoes'
import { PEDIDO_DE_TESTE_DE_INTEGRACAO } from './integracoes-no-painel.service'
import { MENSAGENS_DOS_ALERTAS_DO_MEDX } from './medx/alertas-do-medx'
import { ErroDoMedx } from './medx/erros'
import { LeitorDoMedx } from './medx/leitor-do-medx'
import { RetencaoDoMedx } from './medx/retencao-do-medx'
import type { Transporte } from './medx/transporte'
import { TesteDeConexao } from './teste-de-conexao'

/**
 * O FECHAMENTO DO SERVIDOR DO MEDX POR GRUPO (spec `medx-o-que-e-desta-clinica`
 * R7 LG R-3, R5 LG-7, R10.1; ticket T6c), pela HTTP da API com a sessão do
 * painel, contra Postgres REAL (a função e a tabela da 0122), e o teste de
 * conexão do worker com o MedX FALSO por token.
 *
 * Seams: a HTTP da API e os repositórios sobre Postgres real.
 *
 *  - `IntegracaoNoPainel.temConta` e `clinicasDaConta` (o aviso de revogação):
 *    os nomes só quando a conta é admissível no grupo;
 *  - `GET .../escolhas-anteriores`: só desta clínica, nunca a ativa, os nomes
 *    da trilha das escolhas — inclusive o lado que NÃO mudou na troca;
 *  - `GET .../alertas` e `PUT .../alertas/:id/visto`: os seis tipos do
 *    catálogo, um aberto por tipo, só o tipo e a frase fixa, a retenção.
 */
const URL_MIG =
  process.env['DATABASE_URL_MIGRATE'] ?? 'postgresql://fir_migrate:fir_local_dev@127.0.0.1:4832/fir'
const URL_APP = process.env['DATABASE_URL'] ?? 'postgresql://fir_app:fir_local_dev@127.0.0.1:4832/fir'
const SENHA_OP = 'sete-pedras-no-caminho'
const SENHA_ADM = 'uma-senha-de-clinica-boa'

const sufixo = randomBytes(4).toString('hex')
const USUARIO_OP = `t6c.medx.${sufixo}`
const selo = SeloDeIntegracoes.doAmbiente()
const abertura = AberturaDeIntegracoes.doAmbiente()
const impressoes = ImpressoesDeIntegracoes.doAmbiente()

let app: NestFastifyApplication
let migrate: pg.Client
let banco: BancoService
let operador: string
let painel: string
const clinicas: { id: string; codigo: string }[] = []
const grupos: string[] = []
const tokens: string[] = []
const unidadesVistas: { id: string; documento: string | null }[] = []

// --- o MedX falso: cada token é um usuário de uma conta ----------------------
type ContaFalsa = { usuario: number; unidades: Record<string, unknown>[]; setores: Record<string, unknown>[] }
const porToken = new Map<string, ContaFalsa>()
const transporte: Transporte = async (p) => {
  const token = p.caminho === '/token' ? String((p.corpo as { integrationToken: string }).integrationToken) : String(p.bearer).slice(4)
  const conta = porToken.get(token)
  if (conta === undefined) throw new ErroDoMedx('recusada')
  if (p.caminho === '/token') {
    return JSON.stringify({ accessToken: `jwt-${token}`, expiresInSeconds: 900, scope: 'agenda:read contatos:details:read financas:read lancamentos:read' })
  }
  if (p.caminho === '/agenda/usuario-atual') return JSON.stringify({ id: conta.usuario, nome: 'Integração FIR' })
  if (p.caminho === '/financas/unidades') return JSON.stringify({ unidades: conta.unidades, page: { hasMore: false } })
  if (p.caminho === '/agenda/setores') return JSON.stringify({ items: conta.setores, page: { limit: 100, hasMore: false, nextCursor: null, total: null }, meta: { requestId: 'falso', generatedAt: '2026-01-01T00:00:00-03:00' } })
  if (p.caminho === '/agenda/catalogos') return JSON.stringify({ status: [{ id: 0, nome: 'Agendado' }] })
  throw new Error(`rota inesperada ${p.caminho}`)
}
let idSeguinte = 6_000_000 + randomBytes(2).readUInt16BE(0) * 100
const novoId = () => ++idSeguinte
function unidade(nome: string): Record<string, unknown> {
  const id = novoId()
  const documento = String(randomBytes(6).readUIntBE(0, 6)).padStart(14, '0')
  unidadesVistas.push({ id: String(id), documento })
  return { id, nome, municipio: 'Juazeiro', uf: 'BA', razaoSocial: `${nome} Ltda`, documento }
}
const contaFalsa = (nomes: string[]): ContaFalsa => ({
  usuario: novoId(),
  unidades: nomes.map((n) => unidade(n)),
  setores: nomes.map((n) => ({ id: novoId(), nome: `Setor ${n}` })),
})
const outroUsuario = (c: ContaFalsa): ContaFalsa => ({ usuario: novoId(), unidades: c.unidades, setores: c.setores })
function token(conta: ContaFalsa): string {
  const t = `medx_${randomBytes(18).toString('hex')}`
  porToken.set(t, conta)
  tokens.push(t)
  return t
}
const idDe = (x: Record<string, unknown>) => String(x['id'])

const generosos = () => ({ curto: new LimitePorOrigem(1000, 60_000), longo: new LimitePorOrigem(1000, 3_600_000) })
const leitor = new LeitorDoMedx(transporte)
const testar = (clinica: string) =>
  new TesteDeConexao(banco, abertura, leitor, impressoes, generosos()).executar(clinicaIdDeFonteConfiavel(clinica))

// --- a HTTP --------------------------------------------------------------------
const cookies = (r: { headers: Record<string, string> }): string =>
  ((v: unknown) => (Array.isArray(v) ? (v as string[]) : typeof v === 'string' ? [v] : []))(r.headers['set-cookie'])
    .map((c) => c.split(';')[0]!)
    .join('; ')
const http = () => request(app.getHttpServer())
const rota = (id: string, resto = '') => `/v1/superadmin/clinicas/${id}/integracoes${resto}`
const ler = async (id: string) => (await http().get(rota(id)).set('Cookie', painel).expect(200)).body
const termo = { assinadoEm: '2026-11-24', assinadoPor: 'Dra. Responsável', versao: 'v2' }
const autorizacao = { titularNome: 'Dra. Titular', assinadaPor: 'Dra. Titular', assinadaEm: '2026-11-24', versao: 'v2' }
const confirmacao = { confirmadaPor: 'Dra. Titular, por telefone', confirmadaEm: '2026-11-24' }

async function novaClinica(): Promise<string> {
  const codigo = `t6c-${sufixo}-${clinicas.length}`
  const r = await http()
    .post('/v1/superadmin/clinicas')
    .set('Cookie', painel)
    .send({ codigo, nome: `Clínica T6c ${sufixo} ${clinicas.length}`, fuso: 'America/Bahia', admin: { nome: 'Dra. Teste', usuario: 'teste' } })
    .expect(201)
  clinicas.push({ id: r.body.id as string, codigo })
  return r.body.id as string
}
async function novoGrupo(): Promise<string> {
  await declararAtorSistema(migrate)
  const id = (await migrate.query<{ id: string }>('INSERT INTO grupos (nome) VALUES ($1) RETURNING id', [`Grupo T6c ${sufixo}`])).rows[0]!.id
  grupos.push(id)
  return id
}
async function entrar(clinica: string, grupo: string): Promise<void> {
  await migrate.query(`SELECT set_config('app.pessoa_id', $1, false)`, [`operador:${operador}`])
  await migrate.query('INSERT INTO participacao_clinica_grupo (clinica_id, grupo_id, adicionado_por) VALUES ($1, $2, $3)', [clinica, grupo, operador])
  await declararAtorSistema(migrate)
}
const nomeDa = async (clinica: string) =>
  (await migrate.query<{ nome: string }>('SELECT nome FROM clinicas WHERE id = $1', [clinica])).rows[0]!.nome

async function prontaComChave(chave: string, grupo?: string): Promise<string> {
  const id = await novaClinica()
  if (grupo !== undefined) await entrar(id, grupo)
  await http().put(rota(id, '/chave')).set('Cookie', painel).send({ chave }).expect(200)
  await http().put(rota(id, '/termo')).set('Cookie', painel).send(termo).expect(200)
  expect(await testar(id)).toBe('ok')
  return id
}
const escolher = (id: string, conta: ContaFalsa, i: number, j = i, comConfirmacao = false) =>
  http()
    .put(rota(id, '/escolha'))
    .set('Cookie', painel)
    .send({
      unidadeId: idDe(conta.unidades[i]!),
      setorId: idDe(conta.setores[j]!),
      ...(comConfirmacao ? { confirmacaoDoTitular: confirmacao } : {}),
    })
    .expect(200)

/** Um cartão aberto do MedX trazido pela escolha (o T4 o criaria). */
async function cartaoAbertoDaEscolha(clinica: string, escolhaId: string): Promise<void> {
  await declararAtorSistema(migrate)
  const pessoa = (await migrate.query<{ id: string }>('SELECT id FROM pessoas WHERE clinica_id = $1 LIMIT 1', [clinica])).rows[0]!.id
  const tarefa = (
    await migrate.query<{ id: string }>(
      `INSERT INTO tarefas (clinica_id, solicitante_id, responsavel_id, descricao, prazo, status)
       VALUES ($1, $2, $2, 'Confirmar consulta', '2026-12-01', 'aberta') RETURNING id`,
      [clinica, pessoa],
    )
  ).rows[0]!.id
  await migrate.query(
    `INSERT INTO compromissos_externos (clinica_id, provedor, uid_externo, tarefa_id, inicio, visto_em, referencia_cifrada, escolha_id)
     VALUES ($1, 'medx', $2, $3, '2026-12-01T12:00:00Z', now(), '\\x00', $4)`,
    [clinica, `h:${randomBytes(32).toString('hex')}`, tarefa, escolhaId],
  )
}

type Alerta = { id: string; tipo: string; mensagem: string; em: string; ultimaEm: string; ocorrencias: number; vistoEm: string | null }
const alertas = async (id: string): Promise<Alerta[]> =>
  (await http().get(rota(id, '/alertas')).set('Cookie', painel).expect(200)).body.alertas
const abertos = async (id: string) => (await alertas(id)).filter((a) => a.vistoEm === null).map((a) => [a.tipo, a.ocorrencias])

beforeAll(async () => {
  migrate = new pg.Client({ connectionString: URL_MIG })
  await migrate.connect()
  await declararAtorSistema(migrate)
  operador = (
    await migrate.query<{ id: string }>(`INSERT INTO operadores (usuario, nome, senha_hash) VALUES ($1, 'Dono', $2) RETURNING id`, [
      USUARIO_OP,
      await hashDeSenha(SENHA_OP),
    ])
  ).rows[0]!.id
  banco = new BancoService()
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PEDIDO_DE_TESTE_DE_INTEGRACAO)
    .useValue({ pedir: async () => undefined })
    .compile()
  app = mod.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  await registrarCookie(app)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  painel = cookies(await http().post('/v1/superadmin/entrar').send({ usuario: USUARIO_OP, senha: SENHA_OP }).expect(200))
})

afterAll(async () => {
  await declararAtorSistema(migrate)
  const contas = await migrate.query<{ id: string }>(
    `SELECT conta_do_medx_id AS id FROM impressoes_da_conta_do_medx WHERE impressao_da_unidade = ANY($1)
     UNION SELECT id FROM contas_do_medx WHERE impressao_da_chave_vigente = ANY($2)`,
    [unidadesVistas.map((u) => impressoes.daUnidade('medx', u.id, u.documento, '0')), tokens.map((t) => selo.impressao('medx', t))],
  )
  for (const c of clinicas) await apagarClinicaDeTeste(migrate, c.id)
  for (const g of grupos) await migrate.query('DELETE FROM grupos WHERE id = $1', [g])
  await migrate.query('DELETE FROM impressoes_da_conta_do_medx WHERE conta_do_medx_id = ANY($1::uuid[])', [contas.rows.map((r) => r.id)])
  await migrate.query('DELETE FROM contas_do_medx WHERE id = ANY($1::uuid[])', [contas.rows.map((r) => r.id)])
  await migrate.query('DELETE FROM tentativas_de_operador WHERE identificador = $1', [USUARIO_OP])
  await apagarOperadorDeTeste(migrate, operador)
  await migrate.end()
  await banco.onModuleDestroy()
  await app.close()
})

describe('IntegracaoNoPainel: temConta e clinicasDaConta, o aviso de revogação (R7, LG R-3; SG-4)', () => {
  it('as outras clínicas da conta, por nome, só enquanto a conta é admissível; a pausada pela troca da chave não recebe nome nenhum', async () => {
    const g = await novoGrupo()
    const conta = contaFalsa(['Matriz', 'Filial', 'Anexo'])
    const k = token(conta)
    const nova = await novaClinica()
    expect(await ler(nova)).toMatchObject({ temConta: false, clinicasDaConta: [] })

    const a = await prontaComChave(k, g)
    expect(await ler(a)).toMatchObject({ temConta: true, clinicasDaConta: [] })
    const b = await prontaComChave(k, g)
    const c = await prontaComChave(k, g)
    const [na, nb, nc] = [await nomeDa(a), await nomeDa(b), await nomeDa(c)]
    expect((await ler(a)).clinicasDaConta).toEqual([nb, nc].sort())
    expect((await ler(b)).clinicasDaConta).toEqual([na, nc].sort())

    // Colar a chave esquece a conta: sem conta, sem nomes.
    const solta = await prontaComChave(token(contaFalsa(['Solta'])))
    await http().put(rota(solta, '/chave')).set('Cookie', painel).send({ chave: token(contaFalsa(['Outra'])) }).expect(200)
    expect(await ler(solta)).toMatchObject({ temConta: false, clinicasDaConta: [], contaNoGrupo: null })

    // "Trocar a chave da conta" em A: B e C ficam com a conta, mas pausadas
    // (outra chave): não admissível, então nem a frase nem os nomes.
    await http().put(rota(a, '/chave-da-conta')).set('Cookie', painel).send({ chave: token(outroUsuario(conta)) }).expect(200)
    const pausada = await ler(b)
    expect(pausada).toMatchObject({ temConta: true, clinicasDaConta: [], contaNoGrupo: null })
    expect(JSON.stringify(pausada)).not.toContain(na)
    expect(JSON.stringify(pausada)).not.toContain(nc)
    expect((await ler(a)).clinicasDaConta).toEqual([nb, nc].sort())
  })

  it('a mesma conta numa clínica de OUTRO grupo: recusada, e nenhum nome do grupo atravessa', async () => {
    const conta = contaFalsa(['Sede'])
    const k = token(conta)
    const a = await prontaComChave(k, await novoGrupo())
    const fora = await novaClinica()
    await entrar(fora, await novoGrupo())
    await http().put(rota(fora, '/chave')).set('Cookie', painel).send({ chave: k }).expect(200)
    expect(await testar(fora)).toBe('recusada')
    const lido = await ler(fora)
    expect(lido).toMatchObject({ clinicasDaConta: [], contaNoGrupo: null })
    expect(JSON.stringify(lido)).not.toContain(await nomeDa(a))
  })
})

describe('GET escolhas-anteriores (LG-7)', () => {
  it('as inativas desta clínica, com os nomes da trilha — também o lado que não mudou —, sem a ativa; marcar como errada aparece', async () => {
    const conta = contaFalsa(['Centro', 'Bairro'])
    const id = await prontaComChave(token(conta))
    expect((await http().get(rota(id, '/escolhas-anteriores')).set('Cookie', painel).expect(200)).body).toEqual({ escolhas: [] })

    const primeira = (await escolher(id, conta, 0)).body.integracao.escolha
    await cartaoAbertoDaEscolha(id, primeira.escolhaId)
    expect(await testar(id)).toBe('ok')
    // Só o setor muda: a unidade (Centro) não está no `para` da linha da trilha
    // em que a segunda nasce; o nome vem da linha anterior.
    const segunda = (await escolher(id, conta, 0, 1, true)).body.integracao.escolha
    expect(await testar(id)).toBe('ok')
    const terceira = (await escolher(id, conta, 1, 1, true)).body.integracao.escolha

    const r = await http().get(rota(id, '/escolhas-anteriores')).set('Cookie', painel).expect(200)
    expect(r.body.escolhas.map((e: { escolhaId: string }) => e.escolhaId)).toEqual([segunda.escolhaId, primeira.escolhaId])
    const [e2, e1] = r.body.escolhas
    expect(e1).toEqual({
      escolhaId: primeira.escolhaId,
      unidadeNome: 'Centro',
      setorNome: 'Setor Centro',
      ativaDe: primeira.escolhidaEm,
      ativaAte: segunda.escolhidaEm,
      cartoesAbertos: 1,
      marcadaErradaEm: null,
    })
    expect(e2).toEqual({
      escolhaId: segunda.escolhaId,
      unidadeNome: 'Centro',
      setorNome: 'Setor Bairro',
      ativaDe: segunda.escolhidaEm,
      ativaAte: terceira.escolhidaEm,
      cartoesAbertos: 0,
      marcadaErradaEm: null,
    })
    expect(JSON.stringify(r.body)).not.toContain(terceira.escolhaId)
    expect(JSON.stringify(r.body)).not.toMatch(/[0-9a-f]{64}/)

    await http().put(rota(id, `/escolhas/${primeira.escolhaId}/errada`)).set('Cookie', painel).send({ motivo: 'Setor errado' }).expect(200)
    const depois = (await http().get(rota(id, '/escolhas-anteriores')).set('Cookie', painel).expect(200)).body.escolhas
    expect(depois[1].marcadaErradaEm).toEqual(expect.any(String))
    expect(depois[0].marcadaErradaEm).toBeNull()

    // Outra clínica não vê as escolhas desta.
    const outra = await prontaComChave(token(contaFalsa(['Longe'])))
    expect((await http().get(rota(outra, '/escolhas-anteriores')).set('Cookie', painel).expect(200)).body).toEqual({ escolhas: [] })
  })
})

describe('alertas ao Operador (R10.1)', () => {
  it('troca de escolha e "Trocar a chave da conta": um aberto por tipo, que conta as ocorrências; visto, o próximo abre outro', async () => {
    const conta = contaFalsa(['Norte', 'Sul'])
    const id = await prontaComChave(token(conta))
    await escolher(id, conta, 0)
    expect(await abertos(id)).toEqual([]) // a primeira escolha não é troca
    expect(await testar(id)).toBe('ok')
    await escolher(id, conta, 1, 1, true)
    expect(await abertos(id)).toEqual([['troca_de_escolha', 1]])
    expect(await testar(id)).toBe('ok')
    await escolher(id, conta, 0, 0, true)
    expect(await abertos(id)).toEqual([['troca_de_escolha', 2]])

    await http().put(rota(id, '/chave-da-conta')).set('Cookie', painel).send({ chave: token(outroUsuario(conta)) }).expect(200)
    const lista = await alertas(id)
    expect(lista.map((a) => [a.tipo, a.ocorrencias])).toEqual([
      ['chave_da_conta_trocada', 1],
      ['troca_de_escolha', 2],
    ])
    for (const a of lista) {
      expect(Object.keys(a).sort()).toEqual(['em', 'id', 'mensagem', 'ocorrencias', 'tipo', 'ultimaEm', 'vistoEm'])
      expect(a.mensagem).toBe(MENSAGENS_DOS_ALERTAS_DO_MEDX[a.tipo as keyof typeof MENSAGENS_DOS_ALERTAS_DO_MEDX])
    }
    const texto = JSON.stringify(lista)
    for (const nome of ['Norte', 'Sul', await nomeDa(id)]) expect(texto).not.toContain(nome)

    const troca = lista.find((a) => a.tipo === 'troca_de_escolha')!
    const visto = await http().put(rota(id, `/alertas/${troca.id}/visto`)).set('Cookie', painel).expect(200)
    expect(visto.body).toMatchObject({ id: troca.id, tipo: 'troca_de_escolha', ocorrencias: 2, vistoEm: expect.any(String) })
    // Reentrante: o primeiro "visto" vale.
    expect((await http().put(rota(id, `/alertas/${troca.id}/visto`)).set('Cookie', painel).expect(200)).body).toEqual(visto.body)
    const trilha = await migrate.query(
      `SELECT ator_id FROM auditoria_do_painel WHERE entidade = 'alertas_do_medx' AND entidade_id = $1`,
      [troca.id],
    )
    expect(trilha.rows).toEqual([{ ator_id: operador }, { ator_id: operador }])

    // A próxima troca abre um alerta NOVO; o visto fica, depois dos abertos.
    expect(await testar(id)).toBe('ok')
    await escolher(id, conta, 1, 1, true)
    const agora = await alertas(id)
    expect(agora.map((a) => [a.tipo, a.ocorrencias, a.vistoEm === null])).toEqual([
      ['troca_de_escolha', 1, true],
      ['chave_da_conta_trocada', 1, true],
      ['troca_de_escolha', 2, false],
    ])
  })

  it('o teste de conexão alerta: a mesma conta numa clínica nova, a mudança de conta e a conta ambígua — cada um na clínica dele', async () => {
    const g = await novoGrupo()
    const conta = contaFalsa(['Leste'])
    const k = token(conta)
    const a = await prontaComChave(k, g)
    expect(await abertos(a)).toEqual([])
    const b = await prontaComChave(k, g)
    expect(await abertos(b)).toEqual([['conta_em_clinica_nova', 1]])
    expect(await abertos(a)).toEqual([])
    // Testar de novo, já na conta, não é "clínica nova".
    expect(await testar(b)).toBe('ok')
    expect(await abertos(b)).toEqual([['conta_em_clinica_nova', 1]])

    // Mudança de conta: a autorização era da conta X, e a chave nova cai em Y.
    const x = contaFalsa(['Oeste'])
    const m = await prontaComChave(token(x))
    await http().put(rota(m, '/autorizacao')).set('Cookie', painel).send(autorizacao).expect(200)
    await http().put(rota(m, '/chave')).set('Cookie', painel).send({ chave: token(contaFalsa(['Ilha'])) }).expect(200)
    expect(await testar(m)).toBe('ok')
    expect(await abertos(m)).toEqual([['mudanca_de_conta', 1]])

    // Conta ambígua: as unidades vistas são de duas contas já conhecidas.
    const p = contaFalsa(['Praia'])
    const s = contaFalsa(['Serra'])
    await prontaComChave(token(p))
    await prontaComChave(token(s))
    const amb = await novaClinica()
    await http().put(rota(amb, '/chave')).set('Cookie', painel).send({ chave: token({ usuario: novoId(), unidades: [...p.unidades, ...s.unidades], setores: p.setores }) }).expect(200)
    expect(await testar(amb)).toBe('recusada')
    expect(await abertos(amb)).toEqual([['conta_ambigua', 1]])
  })

  it('isolamento e acesso: o alerta de outra clínica é 404; id que não é uuid é 404; a sessão de clínica não alcança', async () => {
    const conta = contaFalsa(['Um', 'Dois'])
    const id = await prontaComChave(token(conta))
    await escolher(id, conta, 0)
    expect(await testar(id)).toBe('ok')
    await escolher(id, conta, 1, 1, true)
    const alerta = (await alertas(id))[0]!
    const outra = await novaClinica()
    expect(await alertas(outra)).toEqual([])
    await http().put(rota(outra, `/alertas/${alerta.id}/visto`)).set('Cookie', painel).expect(404)
    await http().put(rota(id, '/alertas/nao-e-uuid/visto')).set('Cookie', painel).expect(404)
    await http().put(rota(id, `/alertas/${randomUUID()}/visto`)).set('Cookie', painel).expect(404)
    expect((await alertas(id))[0]!.vistoEm).toBeNull()

    const codigo = clinicas.find((c) => c.id === id)!.codigo
    await declararAtorSistema(migrate)
    await migrate.query(
      `UPDATE pessoas SET senha_hash = $2, senha_provisoria = false, senha_provisoria_expira_em = NULL
        WHERE clinica_id = $1 AND usuario = 'teste'`,
      [id, await hashDeSenha(SENHA_ADM)],
    )
    const sessao = cookies(await http().post('/v1/entrar').send({ clinica: codigo, usuario: 'teste', senha: SENHA_ADM }).expect(200))
    await http().get(rota(id, '/alertas')).set('Cookie', sessao).expect(404)
    await http().put(rota(id, `/alertas/${alerta.id}/visto`)).set('Cookie', sessao).expect(404)
    await http().get(rota(id, '/escolhas-anteriores')).set('Cookie', sessao).expect(404)
    await http().get(rota(id, '/alertas')).expect(404)

    // O balcão não lê nem a tabela nem a função.
    const balcao = new pg.Client({ connectionString: URL_APP })
    await balcao.connect()
    try {
      await expect(balcao.query('SELECT tipo FROM alertas_do_medx')).rejects.toMatchObject({ code: '42501' })
      await expect(balcao.query('SELECT * FROM escolhas_anteriores_do_medx()')).rejects.toMatchObject({ code: '42501' })
    } finally {
      await balcao.end()
    }
  })

  it('retenção: o visto há mais de 90 dias sai no job; o aberto e o visto recente ficam, e nem o worker apaga um aberto', async () => {
    const conta = contaFalsa(['Antigo', 'Novo'])
    const id = await prontaComChave(token(conta))
    await escolher(id, conta, 0)
    expect(await testar(id)).toBe('ok')
    await escolher(id, conta, 1, 1, true)
    await http().put(rota(id, '/chave-da-conta')).set('Cookie', painel).send({ chave: token(outroUsuario(conta)) }).expect(200)
    const [chave, troca] = await alertas(id)
    await http().put(rota(id, `/alertas/${troca!.id}/visto`)).set('Cookie', painel).expect(200)
    const clinica = clinicaIdDeFonteConfiavel(id)

    // Visto ontem: fica.
    expect((await new RetencaoDoMedx(banco).aplicarNaClinica(clinica)).alertas).toBe(0)
    // Nem o worker apaga um aberto, nem um visto recente (o gatilho da 0122).
    await expect(
      banco.comoIntegracoes(clinica, (c) => c.query('DELETE FROM alertas_do_medx WHERE id = $1', [chave!.id])),
    ).rejects.toMatchObject({ constraint: 'alerta_do_medx_so_pela_retencao' })
    await expect(
      banco.comoIntegracoes(clinica, (c) => c.query('DELETE FROM alertas_do_medx WHERE id = $1', [troca!.id])),
    ).rejects.toMatchObject({ constraint: 'alerta_do_medx_so_pela_retencao' })

    await migrate.query(`UPDATE alertas_do_medx SET visto_em = now() - interval '91 days' WHERE id = $1`, [troca!.id])
    expect((await new RetencaoDoMedx(banco).aplicarNaClinica(clinica)).alertas).toBe(1)
    expect((await alertas(id)).map((a) => a.id)).toEqual([chave!.id])
    // Reentrante.
    expect((await new RetencaoDoMedx(banco).aplicarNaClinica(clinica)).alertas).toBe(0)
  })
})
