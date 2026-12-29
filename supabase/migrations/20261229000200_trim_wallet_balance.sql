-- Prevent trailing zeros in wallets.current_balance (e.g. 1556.0000000000000000 -> 1556)
-- caused by numeric scale propagation during trigger arithmetic.
create or replace function public.fn_maintain_wallet_balance()
returns trigger
language plpgsql
as $function$
declare
    v_wallet_type text;
    v_to_wallet_type text;
begin
    -- 1. HOÀN LẠI SỐ DƯ CHO DỮ LIỆU CŨ (Khi DELETE hoặc UPDATE)
    if (TG_OP = 'DELETE' or TG_OP = 'UPDATE') and OLD.deleted_at is null then
        select wallet_type into v_wallet_type from public.wallets where id = OLD.wallet_id;
        if OLD.type in ('expense', 'transfer') then
            update public.wallets
            set current_balance = trim_scale(case when v_wallet_type = 'credit' then current_balance - OLD.amount else current_balance + OLD.amount end)
            where id = OLD.wallet_id;
        elsif OLD.type = 'income' then
            update public.wallets
            set current_balance = trim_scale(case when v_wallet_type = 'credit' then current_balance + OLD.amount else current_balance - OLD.amount end)
            where id = OLD.wallet_id;
        end if;

        if OLD.type = 'transfer' and OLD.to_wallet_id is not null then
            select wallet_type into v_to_wallet_type from public.wallets where id = OLD.to_wallet_id;
            update public.wallets
            set current_balance = trim_scale(case when v_to_wallet_type = 'credit' then current_balance + OLD.amount else current_balance - OLD.amount end)
            where id = OLD.to_wallet_id;
        end if;
    end if;

    -- 2. ÁP DỤNG SỐ DƯ CHO DỮ LIỆU MỚI (Khi INSERT hoặc UPDATE)
    if (TG_OP = 'INSERT' or TG_OP = 'UPDATE') and NEW.deleted_at is null then
        select wallet_type into v_wallet_type from public.wallets where id = NEW.wallet_id;
        if NEW.type in ('expense', 'transfer') then
            update public.wallets
            set current_balance = trim_scale(case when v_wallet_type = 'credit' then current_balance + NEW.amount else current_balance - NEW.amount end)
            where id = NEW.wallet_id;
        elsif NEW.type = 'income' then
            update public.wallets
            set current_balance = trim_scale(case when v_wallet_type = 'credit' then current_balance - NEW.amount else current_balance + NEW.amount end)
            where id = NEW.wallet_id;
        end if;

        if NEW.type = 'transfer' and NEW.to_wallet_id is not null then
            select wallet_type into v_to_wallet_type from public.wallets where id = NEW.to_wallet_id;
            update public.wallets
            set current_balance = trim_scale(case when v_to_wallet_type = 'credit' then current_balance - NEW.amount else current_balance + NEW.amount end)
            where id = NEW.to_wallet_id;
        end if;
    end if;

    return coalesce(NEW, OLD);
end;
$function$;

-- Clean up trailing zeros on existing wallet rows without changing numeric values.
update public.wallets
set current_balance = trim_scale(current_balance)
where current_balance is not null
  and scale(current_balance) > scale(trim_scale(current_balance));
