-- ===========================================================================
-- O PASSO 8 COM PADRÃO (integração MedX, 02/12/2026).
--
-- Uma clínica sem nenhum status marcado como "cancelado" nunca vê uma
-- desmarcação do MedX virar "cancelado" na FIR (o Núcleo GA estava assim).
-- O "Testar conexão", no worker, passa a marcar os status cujo NOME é de
-- desmarcação ("Desmarcado", "Cancelado..."), e só quando o passo 8 está
-- vazio: o que o superadmin escolheu nunca é trocado. Só ids do catálogo da
-- conta, sem paciente.
-- ===========================================================================
SELECT set_config('app.pessoa_id', 'sistema', true);

GRANT UPDATE (status_de_cancelado) ON integracoes_da_clinica TO fir_integracoes;
