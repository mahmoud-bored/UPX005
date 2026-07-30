-- ============================================================
-- Repoint the trigger at Trigger.dev instead of an edge function/n8n.
-- Run against the schema + vector fix + previous trigger migration
-- already in place.
-- ============================================================

create or replace function trg_textbook_document_embed() returns trigger
security definer
set search_path = public, extensions
language plpgsql
as $$
declare
    v_file_link text;
    v_trigger_secret_key text;
begin
    select file_link into v_file_link
    from file
    where file_id = new.oct_text_file_id;

    if v_file_link is null then
        raise warning 'textbook_document_id=% has oct_text_file_id=% but no matching file row',
            new.textbook_document_id, new.oct_text_file_id;
        return new;
    end if;

    update textbook_document
    set chunks_embedding_status = 'processing',
        chunks_embedding_last_attempt_at = now()
    where textbook_document_id = new.textbook_document_id;

    select decrypted_secret into v_trigger_secret_key
        from vault.decrypted_secrets where name = 'trigger_dev_secret_key';

    -- Trigger.dev's public REST endpoint -- no adapter/proxy needed,
    -- pg_net can call this directly.
    perform net.http_post(
        url := 'https://api.trigger.dev/api/v1/tasks/embed-textbook-document/trigger',
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_trigger_secret_key
        ),
        body := jsonb_build_object(
            'payload', jsonb_build_object(
                'textbook_document_id', new.textbook_document_id,
                'file_link', v_file_link
            ),
            'options', jsonb_build_object(
                -- keyed on (document, current OCR file) so a genuine
                -- duplicate fire dedupes, but a later re-OCR still
                -- triggers fresh processing
                'idempotencyKey', 'embed-doc-' || new.textbook_document_id || '-file-' || new.oct_text_file_id
            )
        )
    );

    return new;
end;
$$;

-- triggers themselves are unchanged -- same insert/update-of-oct_text_file_id
-- conditions as before, they just now call the function above, which
-- points at a different destination.


-- ---------- Vault: one secret now, not two ----------
-- Trigger.dev's endpoint URL is fixed/public, so only the API key needs
-- to be a secret. Get this from the Trigger.dev dashboard -> API Keys
-- (starts with tr_prod_... for a production-deployed task).
--
-- select vault.create_secret('tr_prod_xxxxxxxxxxxx', 'trigger_dev_secret_key');


-- ---------- the cron sweep from the earlier migration is no longer needed ----------
-- Trigger.dev retries the task run itself (see retry.maxAttempts in the
-- task definition) with exponential backoff, entirely on their
-- infrastructure. record_textbook_embedding_failure() is now called
-- exactly once, from the task's onFailure hook, only after ALL of
-- Trigger.dev's own retries are exhausted -- so there's no longer a
-- "pending, waiting for something to notice and retry it" state that
-- needs an external poller. chunks_embedding_status still has a
-- meaningful 'pending' value (briefly, before the trigger fires) but
-- nothing needs to sweep for it anymore.
