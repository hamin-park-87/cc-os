"use client";
import { Root } from "@/components/Root";

// 契約管理 직접 주소. 계약 열람자 3명이 아니면 404 화면 (메뉴가 있다는 것 자체를 드러내지 않음)
export default function ContractsPage() {
  return <Root contractsPage />;
}
