-- Anonymous visitors never need the owner check (their policies don't call it).
revoke execute on function public.is_owner() from anon;
