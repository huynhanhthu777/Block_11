-- =====================================================================
-- CHITCHAT-US - Database schema (Supabase / PostgreSQL)
-- Chạy toàn bộ file này trong Supabase -> SQL Editor -> New query -> Run
-- Có thể chạy lại nhiều lần (idempotent).
-- =====================================================================

create extension if not exists pgcrypto;

-- 1) Người dùng (đăng nhập bằng Google) -------------------------------
create table if not exists users (
  id          uuid primary key default gen_random_uuid(),
  google_sub  text not null unique,
  email       text not null,
  name        text not null,
  avatar_url  text,
  last_seen   timestamptz,
  created_at  timestamptz not null default now()
);
-- Tìm kết bạn theo Gmail: không phân biệt hoa/thường
create unique index if not exists users_email_lower_uq on users (lower(email));

-- 2) Phòng chat: 'public' (Chung, Web) và 'dm' (1 phòng riêng cho mỗi cặp bạn bè)
create table if not exists rooms (
  id          bigint generated always as identity primary key,
  name        text not null,
  kind        text not null default 'public' check (kind in ('public','dm')),
  created_at  timestamptz not null default now()
);

-- 3) Kết bạn ------------------------------------------------------------
create table if not exists friendships (
  id            uuid primary key default gen_random_uuid(),
  requester_id  uuid not null references users(id) on delete cascade,
  addressee_id  uuid not null references users(id) on delete cascade,
  status        text not null default 'pending' check (status in ('pending','accepted')),
  room_id       bigint references rooms(id),
  created_at    timestamptz not null default now(),
  check (requester_id <> addressee_id)
);
-- Mỗi cặp (A,B) chỉ có 1 quan hệ, bất kể ai gửi lời mời trước
create unique index if not exists friendships_pair_uq
  on friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));
create index if not exists friendships_addressee_idx on friendships (addressee_id);

-- 4) Ảnh: bytes nằm ở thư mục local (UPLOAD_DIR), DB chỉ lưu metadata ----
create table if not exists images (
  id           uuid primary key default gen_random_uuid(),
  storage_key  text not null unique,           -- tên file ngẫu nhiên do server sinh
  mime         text not null,
  size_bytes   integer not null,
  kind         text not null default 'message' check (kind in ('message','background')),
  owner_id     uuid not null references users(id) on delete cascade,
  status       text not null default 'unattached' check (status in ('unattached','attached')),
  created_at   timestamptz not null default now()
);
create index if not exists images_cleanup_idx on images (status, created_at);

-- 5) Tin nhắn -----------------------------------------------------------
create table if not exists messages (
  id                 bigint generated always as identity primary key,  -- ID do server cấp, dùng để sắp xếp
  room_id            bigint not null references rooms(id) on delete cascade,
  user_id            uuid not null references users(id) on delete cascade,
  display_name       text not null,
  content            text not null,                 -- HTML đã sanitize (nguồn chuẩn)
  format             text not null default 'html',
  version            integer not null default 1,
  client_message_id  text not null,                 -- chống gửi trùng khi retry
  image_id           uuid references images(id),
  created_at         timestamptz not null default now(),
  unique (user_id, client_message_id)
);
create index if not exists messages_room_id_idx on messages (room_id, id);
-- Một ảnh chỉ gắn được vào một message
create unique index if not exists messages_image_uq on messages (image_id) where image_id is not null;

-- 6) Ảnh nền phòng chat của từng người ------------------------------------
create table if not exists room_settings (
  user_id     uuid not null references users(id) on delete cascade,
  room_id     bigint not null references rooms(id) on delete cascade,
  background  text,        -- 'preset:<tên>' hoặc 'image:<imageId>' hoặc null = mặc định
  doodle      text,        -- nét vẽ trực tiếp trên nền (JSON vector)
  updated_at  timestamptz not null default now(),
  primary key (user_id, room_id)
);
-- Cho database đã tạo từ phiên bản cũ:
alter table room_settings add column if not exists doodle text;

-- 7) Bảo mật: bật RLS, KHÔNG tạo policy => anon key không đọc/ghi được gì.
--    Server dùng service_role key (bỏ qua RLS) nên vẫn hoạt động bình thường.
alter table users          enable row level security;
alter table rooms          enable row level security;
alter table friendships    enable row level security;
alter table images         enable row level security;
alter table messages       enable row level security;
alter table room_settings  enable row level security;

-- 8) Seed 2 phòng chung (yêu cầu của bài) -------------------------------
insert into rooms (name, kind)
select v.name, 'public' from (values ('Chung'), ('Web')) as v(name)
where not exists (select 1 from rooms r where r.kind = 'public' and r.name = v.name);

-- 9) Gửi tin nhắn: gắn ảnh + insert message trong CÙNG MỘT transaction ----------
--    Lỗi bất kỳ => rollback toàn bộ (ảnh vẫn 'unattached'), nên không có trạng thái nửa vời.
create or replace function send_message(
  p_room bigint, p_user uuid, p_name text, p_content text, p_cmid text, p_image uuid
) returns bigint language plpgsql as $$
declare v_id bigint;
begin
  if p_image is not null then
    update images set status = 'attached'
     where id = p_image and owner_id = p_user and kind = 'message' and status = 'unattached';
    if not found then
      raise exception 'IMAGE_UNAVAILABLE';
    end if;
  end if;
  insert into messages (room_id, user_id, display_name, content, format, version, client_message_id, image_id)
  values (p_room, p_user, p_name, p_content, 'html', 1, p_cmid, p_image)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function send_message(bigint, uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function send_message(bigint, uuid, text, text, text, uuid) to service_role;