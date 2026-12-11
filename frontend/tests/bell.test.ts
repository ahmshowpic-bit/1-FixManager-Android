import {describe,it,expect} from 'vitest';import {bellState} from '../src/modules/notifications/lib/bellState';
describe('header bell reflects existing active alert cards',()=>{
 it('neutral and no number when empty',()=>expect(bellState([])).toEqual({count:0,attention:false,tone:'empty'}));
 it('green for ready/success only',()=>expect(bellState([{tone:'success'}])).toEqual({count:1,attention:false,tone:'success'}));
 it('red for warning and mixed states, count cards not entity counts',()=>expect(bellState([{tone:'success'},{tone:'warning'},{tone:'danger'}])).toEqual({count:3,attention:true,tone:'attention'}));
});
