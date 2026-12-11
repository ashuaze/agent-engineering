export const user={tenant:'cn', groups:['staff']};
const row=(id,text,doc=id,page=1)=>({id,text,document:doc,version:2,page,tenant:'cn',groups:['staff']});
export function fixture(){
  const active=[
    row('a','差旅 改签 手续费 审批 后 准予 报销','travel',3),
    row('b','出差 改签 报销 凭证 需 提供 变更单 与 发票','travel',4),
    row('c','出差 退票 手续费 报销 标准 单独 计算','cancel',5),
    row('d','住宿 上限 按 城市 档位 计算','stay',2),
    row('e','密码 重置 通过 自助 服务台 办理'),
    row('f','ERR-403 差旅 系统 角色 未开通 请 提交 授权 申请'),
    row('g','出差 改签 费用 统计 报表 口径','analytics'),
    row('h','铁路 票据 遗失 补办 说明'),
    {...row('secret','改签 手续费 报销 高管 专项 规则'),groups:['board']},
    {...row('foreign','差旅 改签 手续费 报销'),tenant:'other'},
    {...row('removed','改签 手续费 报销 旧 规则'),deleted:true}
  ];
  const current=new Map(active.map(d=>[d.id,d]));
  // Simulate stale projections. Old chunks no longer appear in the authoritative view.
  const index=active.map(d=>({...d,groups:[...d.groups]}));
  index.find(d=>d.id==='secret').groups=['staff'];
  index.find(d=>d.id==='removed').deleted=false;
  index.push({...row('old','差旅 改签 手续费 报销 无需 审批','travel'),version:1});
  return {index,current,load:ref=>current.get(ref.id)};
}
export const cases=[
  ['标识符','ERR-403',['f']],
  ['同义表达','口令 忘记',['e']],
  ['跨词汇','酒店 限额',['d']],
  ['两条证据','出差 改签 费用 报销 凭证',['a','b']],
  ['业务近邻','差旅 改签 手续费 报销',['a']],
  ['概念干扰','退票 手续费 报销',['c']],
  ['部分重叠','火车 票据 遗失',['h']],
  ['标识符与主题冲突','ERR-403 出差 改签 费用',['f']]
];
