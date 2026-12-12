export {};
export interface Account {
  id: string;
  name: string;
  code: string;
  platform: string;
  uin: string;
  qq: string;
  avatar: string;
  nick?: string;
  /** 绑定的 Enhanced 账号 ref（yyb 登录成功后写入，用于后续直接取码）。 */
  enhancedRef?: string;
  /** 绑定的 Enhanced 账号 OpenID，便于核对身份。 */
  enhancedOpenid?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AccountsData {
  accounts: Account[];
  nextId: number;
}
