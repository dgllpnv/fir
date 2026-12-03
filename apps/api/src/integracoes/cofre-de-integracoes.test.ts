import { describe, expect, it } from 'vitest'
import {
  AberturaDeIntegracoes,
  ImpressoesDeIntegracoes,
  SeloDeIntegracoes,
  gerarParDeChavesDeIntegracoes,
} from './cofre-de-integracoes'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const TOKEN = 'medx_tok_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const CONTA_X = '33333333-3333-4333-8333-333333333333'
const CONTA_Y = '44444444-4444-4444-8444-444444444444'
const PEPPER = 'pepper-de-teste-com-mais-de-32-caracteres-xx'

function cofre() {
  const par = gerarParDeChavesDeIntegracoes()
  const pepper = 'pepper-de-teste-com-mais-de-32-caracteres-xx'
  return {
    selo: new SeloDeIntegracoes({ chavePublica: par.publica, pepper }),
    abertura: new AberturaDeIntegracoes({ chavePrivada: par.privada }),
  }
}

describe('cofre das integrações (gate S-2, S-3, S-6)', () => {
  it('o que a API sela, só o worker abre — e volta igual', () => {
    const { selo, abertura } = cofre()
    const s = selo.selar(A, 'medx', TOKEN)
    expect(s.cifrado.includes(Buffer.from(TOKEN))).toBe(false)
    expect(abertura.abrir(A, 'medx', s.cifrado, s.versao)).toBe(TOKEN)
  })

  it('o selado da clínica A copiado para a B não abre (AAD com o id do contexto)', () => {
    const { selo, abertura } = cofre()
    const s = selo.selar(A, 'medx', TOKEN)
    expect(abertura.abrir(B, 'medx', s.cifrado, s.versao)).toBeNull()
  })

  it('versão errada, bytes adulterados ou lixo não abrem, e não lançam', () => {
    const { selo, abertura } = cofre()
    const s = selo.selar(A, 'medx', TOKEN)
    expect(abertura.abrir(A, 'medx', s.cifrado, s.versao + 1)).toBeNull()
    const adulterado = Buffer.from(s.cifrado)
    adulterado[adulterado.length - 1] = adulterado[adulterado.length - 1]! ^ 1
    expect(abertura.abrir(A, 'medx', adulterado, s.versao)).toBeNull()
    expect(abertura.abrir(A, 'medx', Buffer.alloc(10), s.versao)).toBeNull()
  })

  it('o worker sela de novo para OUTRA clínica da conta (SG-10): abre só com o AAD dela', () => {
    const { selo, abertura } = cofre()
    const daA = selo.selar(A, 'medx', TOKEN)
    const chave = abertura.abrir(A, 'medx', daA.cifrado, daA.versao)!
    const daB = abertura.selar(B, 'medx', chave)
    expect(daB.cifrado.includes(Buffer.from(TOKEN))).toBe(false)
    expect(abertura.abrir(B, 'medx', daB.cifrado, daB.versao)).toBe(TOKEN)
    expect(abertura.abrir(A, 'medx', daB.cifrado, daB.versao)).toBeNull()
  })

  it('outra chave privada não abre', () => {
    const { selo } = cofre()
    const outra = cofre().abertura
    const s = selo.selar(A, 'medx', TOKEN)
    expect(outra.abrir(A, 'medx', s.cifrado, s.versao)).toBeNull()
  })

  it('cada selagem é diferente (chave efêmera), a impressão é estável e separa tokens', () => {
    const { selo } = cofre()
    const s1 = selo.selar(A, 'medx', TOKEN)
    const s2 = selo.selar(A, 'medx', TOKEN)
    expect(s1.cifrado.equals(s2.cifrado)).toBe(false)
    expect(selo.impressao('medx', TOKEN)).toBe(selo.impressao('medx', TOKEN))
    expect(selo.impressao('medx', TOKEN)).not.toBe(selo.impressao('medx', TOKEN + 'x'))
    expect(selo.impressao('medx', TOKEN)).toMatch(/^[0-9a-f]{64}$/)
    expect(selo.impressao('medx', TOKEN)).not.toContain(TOKEN)
  })

  it('o final da chave mostra só os 4 últimos caracteres', () => {
    expect(SeloDeIntegracoes.finalDaChave(TOKEN)).toBe('6789')
  })

  it('em produção, sem as variáveis, a subida falha', () => {
    const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv
    expect(() => SeloDeIntegracoes.doAmbiente(prod)).toThrow(/FIR_INTEGRACOES/)
    expect(() => AberturaDeIntegracoes.doAmbiente(prod)).toThrow(/FIR_INTEGRACOES/)
  })
})

describe('ids opacos e referência selada (agenda do MedX, B.0, B.4)', () => {
  const a = new AberturaDeIntegracoes({ chavePrivada: gerarParDeChavesDeIntegracoes().privada })

  it('o id opaco é estável, tem forma fixa e separa clínica, conta, tipo e id (R8)', () => {
    const x = a.idOpaco(A, 'medx', CONTA_X, 'agendamento', '-17')
    expect(x).toMatch(/^h:[0-9a-f]{64}$/)
    expect(a.idOpaco(A, 'medx', CONTA_X, 'agendamento', '-17')).toBe(x)
    expect(
      new Set([
        x,
        a.idOpaco(B, 'medx', CONTA_X, 'agendamento', '-17'),
        a.idOpaco(A, 'medx', CONTA_X, 'paciente', '-17'),
        a.idOpaco(A, 'medx', CONTA_X, 'agendamento', '17'),
        a.idOpaco(A, 'medx', CONTA_Y, 'agendamento', '-17'),
      ]).size,
    ).toBe(5)
  })

  it('o paciente 123 da conta nova não casa com o 123 da conta antiga, na mesma clínica (R8, LG-6)', () => {
    expect(a.idOpaco(A, 'medx', CONTA_X, 'paciente', '123')).not.toBe(a.idOpaco(A, 'medx', CONTA_Y, 'paciente', '123'))
  })

  it('outra privada dá outro id opaco', () => {
    const b = new AberturaDeIntegracoes({ chavePrivada: gerarParDeChavesDeIntegracoes().privada })
    expect(b.idOpaco(A, 'medx', CONTA_X, 'paciente', '9')).not.toBe(a.idOpaco(A, 'medx', CONTA_X, 'paciente', '9'))
  })

  it('a referência selada volta só na mesma clínica e com a mesma privada', () => {
    const s = a.selarReferencia(A, 'medx', '123456')
    expect(s.toString('utf8')).not.toContain('123456')
    expect(a.abrirReferencia(A, 'medx', s)).toBe('123456')
    expect(a.abrirReferencia(B, 'medx', s)).toBeNull()
    const b = new AberturaDeIntegracoes({ chavePrivada: gerarParDeChavesDeIntegracoes().privada })
    expect(b.abrirReferencia(A, 'medx', s)).toBeNull()
    const adulterada = Buffer.from(s)
    adulterada[adulterada.length - 1]! ^= 1
    expect(a.abrirReferencia(A, 'medx', adulterada)).toBeNull()
    expect(a.abrirReferencia(A, 'medx', Buffer.alloc(3))).toBeNull()
  })
})

describe('impressões da unidade, do agendamento e da supressão (R1, R5, R8)', () => {
  const imp = new ImpressoesDeIntegracoes({ pepper: PEPPER })

  it('a impressão da unidade é hex de 64, estável, e separa id e documento; o documento não aparece', () => {
    const u = imp.daUnidade('medx', '5', '11.111.111/0001-11', 'u1')
    expect(u).toMatch(/^[0-9a-f]{64}$/)
    expect(imp.daUnidade('medx', '5', '11111111000111', 'u1')).toBe(u)
    expect(u).not.toContain('11111111000111')
    const outras = [
      imp.daUnidade('medx', '6', '11.111.111/0001-11', 'u1'),
      imp.daUnidade('medx', '5', '22.222.222/0001-22', 'u1'),
      imp.daUnidade('medx', '5', null, 'u1'),
    ]
    expect(new Set([u, ...outras]).size).toBe(4)
    // Sem documento: o id com a marca, igual para nulo, vazio e só pontuação.
    expect(imp.daUnidade('medx', '5', null, 'u1')).toBe(imp.daUnidade('medx', '5', ' ', 'u1'))
    expect(imp.daUnidade('medx', '5', '', 'u1')).toBe(imp.daUnidade('medx', '5', '.-/', 'u1'))
  })

  it('unidade sem documento: a "Geral" de duas contas do MedX (usuários diferentes) nunca dá a mesma impressão', () => {
    // A Clínica Rage caía na conta do Dr. Tadeu: as duas têm a "Geral", id 1, sem documento (03/12/2026).
    expect(imp.daUnidade('medx', '1', null, '-1796075993')).not.toBe(imp.daUnidade('medx', '1', null, '-55'))
    // Dentro da conta (uma chave, um usuário) é estável.
    expect(imp.daUnidade('medx', '1', null, '-55')).toBe(imp.daUnidade('medx', '1', '', '-55'))
    // Com documento, o usuário não entra: a mesma unidade em qualquer chave da conta.
    expect(imp.daUnidade('medx', '1', '11.111.111/0001-11', 'a')).toBe(imp.daUnidade('medx', '1', '11111111000111', 'b'))
    // A antiga (só para reconhecer a escolha gravada antes) é outra, e não depende do usuário.
    const antiga = imp.daUnidadeSemDocumentoAntiga('medx', '1')
    expect(antiga).toMatch(/^[0-9a-f]{64}$/)
    expect(antiga).not.toBe(imp.daUnidade('medx', '1', null, '-55'))
  })

  it('a posse do agendamento é da CONTA e do id cru, sem a clínica (R5): duas clínicas da conta dão a mesma', () => {
    const p = imp.doAgendamento('medx', CONTA_X, '991')
    expect(p).toMatch(/^h:[0-9a-f]{64}$/)
    expect(imp.doAgendamento('medx', CONTA_X, '991')).toBe(p)
    expect(imp.doAgendamento('medx', CONTA_Y, '991')).not.toBe(p)
    expect(imp.doAgendamento('medx', CONTA_X, '992')).not.toBe(p)
  })

  it('a supressão por telefone junta o mesmo celular com e sem o nono dígito; a por nome ignora acento e maiúscula', () => {
    const t = imp.supressaoPorTelefone('+55 (71) 99999-0000')
    expect(t).toMatch(/^h:[0-9a-f]{64}$/)
    expect(imp.supressaoPorTelefone('71 9999-0000')).toBe(t)
    expect(imp.supressaoPorTelefone('11 99999-0000')).not.toBe(t)
    expect(imp.supressaoPorTelefone('9999-0000')).toBeNull()
    const n = imp.supressaoPorNome('  Márcia  da SILVA ')
    expect(n).toMatch(/^h:[0-9a-f]{64}$/)
    expect(imp.supressaoPorNome('marcia da silva')).toBe(n)
    expect(imp.supressaoPorNome('   ')).toBeNull()
  })

  it('cada uso tem rótulo próprio: o mesmo texto não dá a mesma impressão em dois usos', () => {
    // O nome "7199990000" e o telefone 7199990000 não colidem.
    expect(imp.supressaoPorNome('7199990000')).not.toBe(imp.supressaoPorTelefone('7199990000'))
    expect(imp.doAgendamento('medx', CONTA_X, '5')).not.toBe(`h:${imp.daUnidade('medx', '5', null, 'u1')}`)
  })

  it('outro pepper dá outras impressões; em produção, sem ele, a subida falha', () => {
    const outro = new ImpressoesDeIntegracoes({ pepper: `${PEPPER}-outro` })
    expect(outro.daUnidade('medx', '5', null, 'u1')).not.toBe(imp.daUnidade('medx', '5', null, 'u1'))
    expect(() => ImpressoesDeIntegracoes.doAmbiente({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toThrow(
      /FIR_INTEGRACOES_PEPPER/,
    )
  })
})
