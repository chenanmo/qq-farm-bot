import type { NotificationTypes } from '../config/notification-types';
import type { RanchAutomationConfig } from '../config/ranch-automation';
export {};
export type PlantingStrategy =
  | 'preferred'
  | 'level'
  | 'max_exp'
  | 'max_fert_exp'
  | 'max_profit'
  | 'max_fert_profit'
  | 'bag_priority';

export type BagSeedFallbackStrategy = Exclude<PlantingStrategy, 'bag_priority'>;

export type FertilizerMode = 'both' | 'normal' | 'organic' | 'smart' | 'none' | 'normal_ripen' | 'organic_ripen';

export type FertilizerLandType = 'blue-crystal' | 'purple-gold' | 'gold' | 'black' | 'red' | 'normal';

export interface AutomationConfig extends RanchAutomationConfig {
  farm: boolean;
  farm_harvest_tiangong: boolean;
  farm_push: boolean;
  land_upgrade: boolean;
  friend: boolean;
  friend_auto_accept: boolean;
  friend_help_exp_limit: boolean;
  friend_steal: boolean;
  friend_help: boolean;
  friend_bad: boolean;
  friend_help_protect_dog_ignore_exp_limit: boolean;
  /** 密友关系等级 >= 4 且对方未关闭权限时，巡查好友顺带帮收成熟作物 */
  friend_close_help_harvest: boolean;
  /** 密友关系等级 >= 4 且对方未关闭权限时，巡查好友用自己背包种子帮种空地 */
  friend_close_help_plant: boolean;
  /** 护主犬礼包次数用完切比熊，次数恢复再切回护主犬。 */
  pet_guard_dog_auto_switch: boolean;
  /** 狗粮不足 2 天且背包没有狗粮时，自动购买 33 点券狗粮礼包。 */
  pet_food_auto_buy: boolean;
  /** 狗粮不足 2 天时自动使用一份狗粮（1天 > 3天 > 5天）。 */
  pet_food_auto_feed: boolean;
  /** 宠物旅行自动化：领奖 / 出游 / 买食物 / 看护换岗，默认全开 */
  travel_auto_enabled: boolean;
  travel_auto_claim_letter: boolean;
  travel_auto_claim_settle: boolean;
  travel_auto_claim_pass: boolean;
  /** 出行初始道具（见面礼）：空请求、服务端幂等，重复调用不会重复发奖。 */
  travel_auto_claim_initial: boolean;
  /** @deprecated 旧的自动出游开关，已合并进 travel_auto_enabled；保留字段只为兼容旧配置。 */
  travel_auto_start_trip: boolean;
  travel_auto_buy_food: boolean;
  /** 库存为 0 时允许用来买食物的货币：默认只开金币 */
  travel_auto_buy_allow_gold: boolean;
  travel_auto_buy_allow_coupon: boolean;
  travel_auto_buy_allow_diamond: boolean;
  travel_auto_guard_swap: boolean;
  /** 自动收取好友赠来的明信片（重复卡会由服务端折成碎片，一并收下） */
  travel_auto_claim_card: boolean;
  /** 自动领取四川图鉴（卡册）进度达标但还没领的档位奖励 */
  travel_auto_claim_book_progress: boolean;
  /** 自动激活文创藏品（0→1 星，只激活不升星） */
  travel_auto_activate_collection: boolean;
  /** 藏品总评分达标后自动领取对应档位的评分奖励（一次打包领取所有达标档） */
  travel_auto_claim_collection_score: boolean;
  /** 自动邀请同游：只在出发后 60 分钟窗口内、且只邀请白名单里的好友 */
  travel_auto_invite: boolean;
  /** 自动接受同游邀请：只接受白名单里的好友，自己已在旅行中时不接受 */
  travel_auto_accept_invite: boolean;
  /** 自动邀请白名单（好友 uid；空列表=一个都不邀请，不是「全部」） */
  travel_auto_invite_uids: string[];
  /** 自动接受白名单（好友 uid；空列表=一个都不接受） */
  travel_auto_accept_uids: string[];
  task: boolean;
  fertilizer_gift: boolean;
  fertilizer_buy_organic: boolean;
  fertilizer_buy_normal: boolean;
  mystery_shop_auto_buy: boolean;
  mystery_shop_allow_gold: boolean;
  mystery_shop_allow_coupon: boolean;
  mystery_shop_allow_gold_bean: boolean;
  mystery_shop_allow_diamond: boolean;
  mystery_shop_arrival_notify: boolean;
  mystery_shop_purchase_notify: boolean;
  rare_shop_auto_refresh: boolean;
  rare_shop_allow_gold: boolean;
  rare_shop_allow_diamond: boolean;
  rare_shop_purchase_notify: boolean;
  rare_shop_execute_time: string;
  rare_shop_stagger_minutes: number;
  rare_shop_only_missing_illustrated: boolean;
  sell: boolean;
  fertilizer: FertilizerMode;
  fertilizer_multi_season: boolean;
  fertilizer_land_types: FertilizerLandType[];
  fertilizer_smart_seconds: number;
  skip_own_weed_bug: boolean;
  skip_auto_social_cleanup: boolean;
  show_manual_fertilizer: boolean;
  /** QQ 餐厅日常自动化：总开关默认关闭 */
  restaurant_auto_enabled: boolean;
  restaurant_auto_task: boolean;
  restaurant_auto_activity_claim: boolean;
  restaurant_auto_mall_free: boolean;
  restaurant_auto_mall_daily_welfare: boolean;
  restaurant_auto_mall_opening_share: boolean;
  restaurant_auto_clean_trash: boolean;
  restaurant_auto_clean_social_items: boolean;
  restaurant_auto_use_items: boolean;
  restaurant_auto_use_decor: boolean;
  restaurant_auto_gift_decor: boolean;
  restaurant_decor_gift_gids: string[];
  restaurant_auto_study_fast: boolean;
  restaurant_auto_study_all_dishes: boolean;
  restaurant_max_actions: number;
  restaurant_max_seconds: number;
  restaurant_restock_target: number;
  restaurant_coin_limit: number;
  restaurant_coin_daily: number;
  restaurant_voucher_daily: number;
  restaurant_diamond_daily: number;
  restaurant_voucher_reserve: number;
  restaurant_diamond_reserve: number;
  restaurant_auto_buy_takeout: boolean;
  restaurant_auto_buy_takeout_count: number;
  restaurant_auto_study: boolean;
  restaurant_auto_recall_study: boolean;
  restaurant_auto_research_recipe: boolean;
  restaurant_auto_select_dish: boolean;
  restaurant_auto_hire: boolean;
  restaurant_auto_hire_permanent: boolean;
  restaurant_auto_restock: boolean;
  restaurant_auto_claim_reward: boolean;
  restaurant_auto_patrol: boolean;
  restaurant_auto_mooch: boolean;
  restaurant_auto_place_items: boolean;
  /** 餐厅设施自动升级：只花美食金币，不花钻石 */
  restaurant_auto_upgrade_facilities: boolean;
  restaurant_auto_buy_takeout_voucher: boolean;
  restaurant_auto_buy_takeout_voucher_count: number;
  restaurant_auto_buy_takeout_diamond: boolean;
  restaurant_auto_buy_takeout_diamond_count: number;
  restaurant_auto_buy_takeout_limited_voucher: boolean;
  restaurant_auto_buy_takeout_limited_diamond: boolean;
  restaurant_auto_buy_takeout_limited_diamond_count: number;
  restaurant_interval_minutes: number;
  restaurant_interval_min_minutes: number;
  restaurant_interval_max_minutes: number;
  restaurant_coin_reserve: number;
  restaurant_daily_coin_limit: number;
  restaurant_hire_hours: number;
  restaurant_hire_limit: number;
  restaurant_hire_roles: number[];
  restaurant_friend_gids: string[];
  restaurant_friend_blacklist: string[];
  restaurant_quiet_enabled: boolean;
  restaurant_quiet_start: string;
  restaurant_quiet_end: string;
  restaurant_restock_threshold: number;
  restaurant_restock_count: number;
  restaurant_dish_strategy: 'level' | 'exp' | 'profit' | 'preferred';
  restaurant_main_dish: number;
  restaurant_side_dish: number;
  restaurant_fallback_strategy: 'none' | 'level' | 'exp' | 'profit';
  restaurant_inventory_first: boolean;
  restaurant_allow_stock_loss: boolean;
  restaurant_decor_budget: number;
  restaurant_auto_reveal_hint: boolean;
}

export interface IntervalConfig {
  farm: number;
  farmMin: number;
  farmMax: number;
  friendMin: number;
  friendMax: number;
  helpMin: number;
  helpMax: number;
  stealMin: number;
  stealMax: number;
  [key: string]: number;
}

export interface QuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  continueFarm: boolean;
  /** 密友互助是否也受静默时段限制；false 时静默时段仍可执行密友帮收/帮种。 */
  closeHelpQuiet: boolean;
}

export interface AccountConfig {
  automation: AutomationConfig;
  plantingStrategy: PlantingStrategy;
  preferredSeedId: number;
  intervals: IntervalConfig;
  friendQuietHours: QuietHoursConfig;
  knownFriendGids: number[];
  knownFriendGidSyncCooldownSec: number;
  friendsListCacheTtlSec: number;
  friendBlacklist: number[];
  friendBadTargets: number[];
  ranchFriendBlacklist: number[];
  plantBlacklist: number[];
  stealDelaySeconds: number;
  plantOrderRandom: boolean;
  plantDelaySeconds: number;
  plantIntervalSeconds: number;
  fertilizerBuyOrganicCount: number;
  fertilizerBuyOrganicThresholdHours: number;
  fertilizerBuyNormalCount: number;
  fertilizerBuyNormalThresholdHours: number;
  fertilizerBuyCheckIntervalMinutes: number;
  /** 每天检查邮箱奖励的时间（0-23 点，默认 10 点）；到点后每天只触发一次。 */
  emailClaimHour: number;
  bagSeedPriority: number[];
  /** 是否为明确排在前面的多格背包种子保留尚未连成布局的空地。 */
  bagSeedMultiLandReservationEnabled: boolean;
  /** seedId -> 允许种植的土地类型。缺 key 视为不限制。 */
  bagSeedLandTypes: Record<string, FertilizerLandType[]>;
  /** 未单独配置土地类型的背包种子使用的默认土地类型；空数组视为不限制。 */
  bagSeedDefaultLandTypes: FertilizerLandType[];
  bagSeedFallbackStrategy: BagSeedFallbackStrategy;
  autoAcceptFriendMinLevel: number;
  autoAcceptRequireOwnLevel: boolean;
  autoAcceptHarvestStealEnabled: boolean;
  autoAcceptHarvestStealHarvest: number;
  autoAcceptHarvestStealSteal: number;
}

export interface OfflineReminderChannel {
  channel: string;
  enabled: boolean;
  endpoint: string;
  token: string;
  secret: string;
}

export interface OfflineReminder {
  notificationTypes: NotificationTypes;
  channels: OfflineReminderChannel[];
  channel: string;
  endpoint: string;
  token: string;
  secret: string;
  title: string;
  msg: string;
  offlineDeleteSec: number;
}

export interface UIConfig {
  theme: 'light' | 'dark';
}

export interface LoginSettings {
  wechatQrLogin: boolean;
  qqQrLogin: boolean;
  napCatEndpoint: string;
  napCatSignature: string;
  /** 启用外部 Enhanced 取码（仅微信端小程序 Code）。 */
  enhancedEnabled: boolean;
  enhancedBaseUrl: string;
  /** 调 /wxapp/getCode 的协议令牌；接口返回前端时脱敏。 */
  enhancedProtocolToken: string;
  /** 调 /integration/* 的集成令牌；接口返回前端时脱敏。 */
  enhancedIntegrationToken: string;
  /** 默认账号 ref：纯数字按账号 ID/UIN，否则按 OpenID。 */
  enhancedRef: string;
  /** yyb 默认扫码渠道（pcmgr/appstore/gameassist/ldplayer/qbbrowser）；登录弹窗切换后持久化。 */
  enhancedProduct: string;
  enhancedTimeoutMs?: number;
  /** 同一 ref 的最小取码间隔。 */
  enhancedMinIntervalMs?: number;
}

export interface DeviceInfo {
  os: string;
  clientVersion: string;
  sysSoftware: string;
  network: string;
  memory: string;
  deviceId: string;
  userAgent: string;
}

export interface SystemConfig {
  serverUrl: string;
  clientVersion: string;
  clientVersionUpdatedAt?: number;
  wxClientVersion: string;
  wxClientVersionUpdatedAt?: number;
  platform: string;
  os: string;
  timeZone: string;
  deviceInfo: DeviceInfo;
}

export interface GlobalConfig {
  accountConfigs: Record<string, AccountConfig>;
  defaultAccountConfig: AccountConfig;
  ui: UIConfig;
  loginSettings: LoginSettings;
  offlineReminder: OfflineReminder;
  systemConfig: SystemConfig | null;
}
