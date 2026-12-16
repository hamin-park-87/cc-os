-- 크리에이터 PR 안건 데이터 보안 보완 — 2026-12 정비 2차 작업 0
-- Supabase → SQL Editor에 전체를 붙여넣고 Run. 다시 실행해도 안전합니다. 기존 데이터는 바꾸지 않습니다. (drop·delete 없음)
--
-- 하는 일
--  1) 크리에이터 전용 보기(view) creator_deals 를 만듭니다.
--     본인 안건만, 화면에 필요한 칸만 담습니다:
--       번호·안건명·의뢰사·담당·납기·업로드일·인입일·단계·PR 비용·2차 활용비·본인 쉐어(정산 계산용)·
--       대시보드 링크(share_token)·게시물 연결(content_id)·제작 일정(sched)·見送り 여부
--     빠지는 내부 칸: next_action, next_action_due, ball_holder, share_company, needs_check(_reason),
--       gmail/slack 스레드 링크, slack_threads, brief·brief_raw·brief_summary, 청구서·입금 확인 칸, tax, registered_by 등
--  2) 원본 deals 표는 크리에이터가 직접 못 읽게 합니다. (기존 정책 deals_creator 를 "아무 줄도 안 보임"으로 바꿈)
--     → 운영진(deals_admin 정책)은 그대로. 브랜드는 원래부터 deals를 읽을 수 없음(정책 없음).
--  3) deals를 참조하던 크리에이터용 정책 3개(코멘트·비용 제안·단계 이력)가 계속 본인 안건을 찾을 수 있게
--     security definer 함수 my_deal_ids() 로 바꿉니다.
--
-- 실행 전에도 사이트는 정상 동작합니다. (화면은 creator_deals 가 없으면 지금처럼 deals에서 읽음)
-- 실행 후 화면은 크리에이터일 때 creator_deals 에서 읽습니다. 운영진 화면은 변화 없음.

-- 1) 본인 안건 id 목록 (정책 안에서 deals의 RLS를 거치지 않고 찾기 위함)
create or replace function my_deal_ids() returns setof uuid
  language sql stable security definer set search_path = public as $$
  select d.id from deals d where d.creator_id = my_creator_id()
$$;

-- 2) 크리에이터 전용 보기 — 보기 소유자 권한으로 deals를 읽되, where 로 본인 줄만 돌려줌
create or replace view creator_deals with (security_barrier = true) as
  select d.id, d.code, d.pr_seq, d.title, d.client, d.creator_id, d.manager, d.type,
         d.fee, d.secondary_fee, d.share_creator,
         d.due_date, d.upload_date, d.received_date, d.step,
         d.content_id, d.sched, d.share_token, d.dropped_at, d.created_at
  from deals d
  where d.creator_id is not null and d.creator_id = my_creator_id();

-- 읽기만 허용 (보기를 통한 수정·추가·삭제 차단, 로그인 안 한 사용자 차단)
revoke all on creator_deals from public;
revoke all on creator_deals from anon;
revoke all on creator_deals from authenticated;
grant select on creator_deals to authenticated;

-- 3) 원본 deals: 크리에이터 직접 조회 차단 (정책을 지우지 않고 조건만 false 로)
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deals' and policyname = 'deals_creator') then
    execute 'alter policy deals_creator on public.deals using (false)';
  end if;
end $$;

-- 4) deals를 참조하던 크리에이터용 정책 → my_deal_ids() 로
do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deal_comments' and policyname = 'deal_comments_creator_read') then
    execute 'alter policy deal_comments_creator_read on public.deal_comments using (deal_id in (select my_deal_ids()))';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'fee_proposals' and policyname = 'fee_proposals_creator') then
    execute 'alter policy fee_proposals_creator on public.fee_proposals using (deal_id in (select my_deal_ids()))';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'deal_step_events' and policyname = 'deal_step_events_creator') then
    execute 'alter policy deal_step_events_creator on public.deal_step_events using (deal_id in (select my_deal_ids()))';
  end if;
end $$;

notify pgrst, 'reload schema';

-- ─ 확인용 (실행 후, 결과만 보는 쿼리 · 데이터 변경 없음) ─
-- select policyname, qual from pg_policies where tablename = 'deals';           -- deals_creator 의 qual 이 false
-- select grantee, privilege_type from information_schema.role_table_grants where table_name = 'creator_deals'; -- authenticated SELECT 만
